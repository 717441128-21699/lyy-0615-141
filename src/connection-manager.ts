import { WebSocket, WebSocketServer } from 'ws';
import { IncomingMessage } from 'http';
import { v4 as uuidv4 } from 'uuid';
import { BoardStore } from './board-store';
import { Operation, WSMessage, ClientState, OpResult } from './types';
import { PermissionManager } from './permissions';

interface PresenceInfo {
  userId: string;
  userName: string;
  boardId: string;
  connectedAt: number;
}

export class ConnectionManager {
  private wss: WebSocketServer;
  private clients: Map<string, ClientState> = new Map();
  private boardSubs: Map<string, Set<string>> = new Map();
  private boardStore: BoardStore;
  private permManager: PermissionManager;
  private userNames: Map<string, string> = new Map();

  constructor(boardStore: BoardStore, permManager: PermissionManager) {
    this.boardStore = boardStore;
    this.permManager = permManager;

    this.wss = new WebSocketServer({ noServer: true });

    this.wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });
  }

  getUpgradeHandler() {
    return (req: IncomingMessage, socket: any, head: Buffer) => {
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    };
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const clientId = uuidv4();
    const url = new URL(req.url || '', `http://${req.headers.host}`);
    const userId = url.searchParams.get('userId') || uuidv4();
    const userName = url.searchParams.get('userName') || `User-${userId.slice(0, 4)}`;

    this.userNames.set(userId, userName);

    const clientState: ClientState = {
      ws,
      userId,
      boardId: null,
      lastSeq: 0,
      connectedAt: Date.now(),
    };

    this.clients.set(clientId, clientState);

    this.send(ws, {
      type: 'ack',
      payload: { clientId, userId, userName },
    });

    ws.on('message', (data: Buffer) => {
      try {
        const msg = JSON.parse(data.toString()) as WSMessage;
        this.handleMessage(clientId, msg);
      } catch (err) {
        this.send(ws, {
          type: 'error',
          payload: { message: 'Invalid message format' },
        });
      }
    });

    ws.on('close', () => {
      this.handleDisconnect(clientId);
    });

    ws.on('error', () => {
      this.handleDisconnect(clientId);
    });
  }

  private handleMessage(clientId: string, msg: WSMessage): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    switch (msg.type) {
      case 'op':
        this.handleOperation(clientId, msg.payload);
        break;
      case 'sync':
        this.handleSync(clientId, msg.payload);
        break;
      case 'undo':
        this.handleUndo(clientId);
        break;
      default:
        this.send(client.ws, {
          type: 'error',
          payload: { message: `Unknown message type: ${msg.type}` },
        });
    }
  }

  private handleOperation(clientId: string, opData: any): void {
    const client = this.clients.get(clientId);
    if (!client || !client.boardId) {
      this.sendToClient(clientId, {
        type: 'error',
        payload: { message: 'Not joined to a board' },
      });
      return;
    }

    if (!this.permManager.canEdit(client.boardId, client.userId)) {
      this.sendToClient(clientId, {
        type: 'error',
        payload: { message: 'Permission denied: viewer cannot edit' },
      });
      return;
    }

    const seq = this.boardStore.getNextSeq(client.boardId);

    const op: Operation = {
      ...opData,
      id: opData.id || uuidv4(),
      boardId: client.boardId,
      userId: client.userId,
      timestamp: Date.now(),
      seq,
    };

    const result = this.boardStore.applyOp(op);

    if (result.success && result.operation) {
      this.broadcastToBoard(client.boardId, {
        type: 'op',
        payload: {
          operation: result.operation,
          conflictResolution: result.conflictResolution || null,
        },
      }, clientId);

      this.sendToClient(clientId, {
        type: 'ack',
        payload: { opId: op.id, seq },
      });
    } else {
      this.sendToClient(clientId, {
        type: 'error',
        payload: {
          opId: op.id,
          message: result.error,
          conflictResolution: result.conflictResolution,
        },
      });
    }
  }

  private handleSync(clientId: string, payload: { boardId: string; lastSeq?: number }): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    const { boardId, lastSeq = 0 } = payload;

    const role = this.boardStore.getMemberRole(boardId, client.userId);
    if (!role) {
      this.sendToClient(clientId, {
        type: 'error',
        payload: { message: 'Not a member of this board' },
      });
      return;
    }

    if (client.boardId && client.boardId !== boardId) {
      this.unsubscribeFromBoard(clientId, client.boardId);
    }

    client.boardId = boardId;
    client.lastSeq = lastSeq;

    this.subscribeToBoard(clientId, boardId);

    if (lastSeq === 0) {
      const snapshot = this.boardStore.getBoardSnapshot(boardId);
      if (snapshot) {
        this.sendToClient(clientId, {
          type: 'board_state',
          payload: snapshot,
        });
      }
    } else {
      const missedOps = this.boardStore.getOpsSince(boardId, lastSeq);
      if (missedOps.length > 0) {
        this.sendToClient(clientId, {
          type: 'sync',
          payload: { operations: missedOps },
        });
      } else {
        const snapshot = this.boardStore.getBoardSnapshot(boardId);
        if (snapshot) {
          this.sendToClient(clientId, {
            type: 'board_state',
            payload: snapshot,
          });
        }
      }
    }

    this.broadcastPresence(boardId);
  }

  private handleUndo(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client || !client.boardId) {
      this.sendToClient(clientId, {
        type: 'error',
        payload: { message: 'Not joined to a board' },
      });
      return;
    }

    if (!this.permManager.canEdit(client.boardId, client.userId)) {
      this.sendToClient(clientId, {
        type: 'error',
        payload: { message: 'Permission denied: viewer cannot undo' },
      });
      return;
    }

    const result = this.boardStore.undo(client.boardId, client.userId);

    if (result.success && result.operation) {
      this.broadcastToBoard(client.boardId, {
        type: 'undo',
        payload: {
          operation: result.operation,
          undoneBy: client.userId,
        },
      });
    } else {
      this.sendToClient(clientId, {
        type: 'error',
        payload: { message: result.error || 'Undo failed' },
      });
    }
  }

  private handleDisconnect(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    if (client.boardId) {
      this.unsubscribeFromBoard(clientId, client.boardId);
      this.broadcastPresence(client.boardId);
    }

    this.clients.delete(clientId);
  }

  private subscribeToBoard(clientId: string, boardId: string): void {
    if (!this.boardSubs.has(boardId)) {
      this.boardSubs.set(boardId, new Set());
    }
    this.boardSubs.get(boardId)!.add(clientId);
  }

  private unsubscribeFromBoard(clientId: string, boardId: string): void {
    const subs = this.boardSubs.get(boardId);
    if (subs) {
      subs.delete(clientId);
      if (subs.size === 0) {
        this.boardSubs.delete(boardId);
      }
    }
  }

  broadcastToBoard(boardId: string, message: WSMessage, excludeClientId?: string): void {
    const subs = this.boardSubs.get(boardId);
    if (!subs) return;

    const data = JSON.stringify(message);

    for (const cid of subs) {
      if (cid === excludeClientId) continue;
      const client = this.clients.get(cid);
      if (client && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(data);
      }
    }
  }

  private sendToClient(clientId: string, message: WSMessage): void {
    const client = this.clients.get(clientId);
    if (client) {
      this.send(client.ws, message);
    }
  }

  private send(ws: WebSocket, message: WSMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private broadcastPresence(boardId: string): void {
    const subs = this.boardSubs.get(boardId);
    if (!subs) return;

    const users: PresenceInfo[] = [];
    for (const cid of subs) {
      const client = this.clients.get(cid);
      if (client) {
        users.push({
          userId: client.userId,
          userName: this.userNames.get(client.userId) || client.userId,
          boardId,
          connectedAt: client.connectedAt,
        });
      }
    }

    this.broadcastToBoard(boardId, {
      type: 'presence',
      payload: { users },
    });
  }

  getOnlineUsers(boardId: string): PresenceInfo[] {
    const subs = this.boardSubs.get(boardId);
    if (!subs) return [];

    const users: PresenceInfo[] = [];
    for (const cid of subs) {
      const client = this.clients.get(cid);
      if (client) {
        users.push({
          userId: client.userId,
          userName: this.userNames.get(client.userId) || client.userId,
          boardId,
          connectedAt: client.connectedAt,
        });
      }
    }
    return users;
  }
}
