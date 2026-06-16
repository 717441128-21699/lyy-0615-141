import { v4 as uuidv4 } from 'uuid';
import {
  Board,
  Card,
  Column,
  BoardMember,
  Operation,
  OpResult,
  ConflictResolution,
  UndoEntry,
  BoardSnapshot,
  Role,
} from './types';
import { generatePositionBetween, comparePositions } from './fractional-index';

export class BoardStore {
  private boards: Map<string, Board> = new Map();
  private opLogs: Map<string, Operation[]> = new Map();
  private undoStacks: Map<string, UndoEntry[]> = new Map();

  createBoard(id: string, name: string, ownerUserId: string): Board {
    const board: Board = {
      id,
      name,
      columns: new Map(),
      cards: new Map(),
      members: new Map(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      version: 0,
    };

    const ownerMember: BoardMember = {
      userId: ownerUserId,
      role: 'owner',
      joinedAt: Date.now(),
    };
    board.members.set(ownerUserId, ownerMember);

    this.boards.set(id, board);
    this.opLogs.set(id, []);
    this.undoStacks.set(id, []);

    this.addDefaultColumns(board);

    return board;
  }

  private addDefaultColumns(board: Board): void {
    const defaultColumns = ['To Do', 'In Progress', 'Done'];
    let prevPos: string | null = null;

    for (const name of defaultColumns) {
      const pos = generatePositionBetween(prevPos, null);
      const column: Column = {
        id: uuidv4(),
        boardId: board.id,
        name,
        position: pos,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      board.columns.set(column.id, column);
      prevPos = pos;
    }
  }

  getBoard(id: string): Board | undefined {
    return this.boards.get(id);
  }

  getBoardSnapshot(boardId: string): BoardSnapshot | undefined {
    const board = this.boards.get(boardId);
    if (!board) return undefined;

    const opLog = this.opLogs.get(boardId) || [];
    const lastSeq = opLog.length > 0 ? opLog[opLog.length - 1].seq : 0;

    return {
      id: board.id,
      name: board.name,
      columns: Array.from(board.columns.values()).sort((a, b) =>
        comparePositions(a.position, b.position)
      ),
      cards: Array.from(board.cards.values()).sort((a, b) =>
        comparePositions(a.position, b.position)
      ),
      members: Array.from(board.members.values()),
      version: board.version,
      lastSeq,
    };
  }

  getOpsSince(boardId: string, sinceSeq: number): Operation[] {
    const log = this.opLogs.get(boardId);
    if (!log) return [];
    return log.filter((op) => op.seq > sinceSeq);
  }

  getOpLog(boardId: string): Operation[] {
    return this.opLogs.get(boardId) || [];
  }

  appendOp(boardId: string, op: Operation): void {
    const log = this.opLogs.get(boardId);
    if (log) {
      log.push(op);
    }
  }

  getNextSeq(boardId: string): number {
    const log = this.opLogs.get(boardId);
    if (!log || log.length === 0) return 1;
    return log[log.length - 1].seq + 1;
  }

  applyOp(op: Operation): OpResult {
    const board = this.boards.get(op.boardId);
    if (!board) {
      return { success: false, error: 'Board not found' };
    }

    let result: OpResult;

    switch (op.type) {
      case 'card.create':
        result = this.applyCardCreate(board, op);
        break;
      case 'card.update':
        result = this.applyCardUpdate(board, op);
        break;
      case 'card.delete':
        result = this.applyCardDelete(board, op);
        break;
      case 'card.move':
        result = this.applyCardMove(board, op);
        break;
      case 'column.create':
        result = this.applyColumnCreate(board, op);
        break;
      case 'column.update':
        result = this.applyColumnUpdate(board, op);
        break;
      case 'column.delete':
        result = this.applyColumnDelete(board, op);
        break;
      case 'column.reorder':
        result = this.applyColumnReorder(board, op);
        break;
      default:
        result = { success: false, error: `Unknown operation type` };
    }

    if (result.success) {
      board.version++;
      board.updatedAt = Date.now();
      this.appendOp(op.boardId, op);
    }

    return result;
  }

  private applyCardCreate(board: Board, op: Operation): OpResult {
    if (op.type !== 'card.create') return { success: false, error: 'Type mismatch' };

    const card: Card = {
      id: op.payload.cardId,
      boardId: op.boardId,
      columnId: op.payload.columnId,
      title: op.payload.title,
      description: op.payload.description,
      position: op.payload.position,
      createdBy: op.userId,
      createdAt: op.timestamp,
      updatedAt: op.timestamp,
      version: 1,
    };

    board.cards.set(card.id, card);

    const compensatingOp: Operation = {
      id: uuidv4(),
      type: 'card.delete',
      boardId: op.boardId,
      userId: op.userId,
      timestamp: Date.now(),
      seq: 0,
      payload: { cardId: card.id },
    };

    this.pushUndo(board.id, op.id, op.userId, compensatingOp);

    return { success: true, operation: op };
  }

  private applyCardUpdate(board: Board, op: Operation): OpResult {
    if (op.type !== 'card.update') return { success: false, error: 'Type mismatch' };

    const card = board.cards.get(op.payload.cardId);
    if (!card) return { success: false, error: 'Card not found' };

    const compensatingOp: Operation = {
      id: uuidv4(),
      type: 'card.update',
      boardId: op.boardId,
      userId: op.userId,
      timestamp: Date.now(),
      seq: 0,
      payload: {
        cardId: card.id,
        title: card.title,
        description: card.description,
      },
    };

    if (op.payload.title !== undefined) card.title = op.payload.title;
    if (op.payload.description !== undefined) card.description = op.payload.description;
    card.updatedAt = Date.now();
    card.version++;

    this.pushUndo(board.id, op.id, op.userId, compensatingOp);

    return { success: true, operation: op };
  }

  private applyCardDelete(board: Board, op: Operation): OpResult {
    if (op.type !== 'card.delete') return { success: false, error: 'Type mismatch' };

    const card = board.cards.get(op.payload.cardId);
    if (!card) return { success: false, error: 'Card not found' };

    const compensatingOp: Operation = {
      id: uuidv4(),
      type: 'card.create',
      boardId: op.boardId,
      userId: op.userId,
      timestamp: Date.now(),
      seq: 0,
      payload: {
        cardId: card.id,
        columnId: card.columnId,
        title: card.title,
        description: card.description,
        position: card.position,
      },
    };

    board.cards.delete(op.payload.cardId);

    this.pushUndo(board.id, op.id, op.userId, compensatingOp);

    return { success: true, operation: op };
  }

  private applyCardMove(board: Board, op: Operation): OpResult {
    if (op.type !== 'card.move') return { success: false, error: 'Type mismatch' };

    const card = board.cards.get(op.payload.cardId);
    if (!card) return { success: false, error: 'Card not found' };

    if (op.payload.expectedVersion !== card.version) {
      const resolution = this.resolveMoveConflict(board, card, op);
      if (resolution.strategy === 'reject') {
        return {
          success: false,
          error: 'Conflict detected and rejected',
          conflictResolution: resolution,
        };
      }
      return {
        success: true,
        operation: resolution.compensatedOp,
        conflictResolution: resolution,
      };
    }

    const compensatingOp: Operation = {
      id: uuidv4(),
      type: 'card.move',
      boardId: op.boardId,
      userId: op.userId,
      timestamp: Date.now(),
      seq: 0,
      payload: {
        cardId: card.id,
        fromColumnId: op.payload.toColumnId,
        toColumnId: card.columnId,
        position: card.position,
        expectedVersion: card.version + 1,
      },
    };

    card.columnId = op.payload.toColumnId;
    card.position = op.payload.position;
    card.updatedAt = Date.now();
    card.version++;

    this.pushUndo(board.id, op.id, op.userId, compensatingOp);

    return { success: true, operation: op };
  }

  private resolveMoveConflict(
    board: Board,
    card: Card,
    op: Operation
  ): ConflictResolution {
    if (op.type !== 'card.move') {
      return {
        strategy: 'reject',
        winner: '',
        reason: 'Type mismatch',
      };
    }

    const recentMoves = this.getOpsSince(op.boardId, card.version).filter(
      (o) => o.type === 'card.move' && o.type === 'card.move' && 'cardId' in o.payload && o.payload.cardId === card.id
    );

    if (recentMoves.length === 0) {
      card.columnId = op.payload.toColumnId;
      card.position = op.payload.position;
      card.updatedAt = Date.now();
      card.version++;

      return {
        strategy: 'last_write_wins',
        winner: op.userId,
        loser: card.createdBy,
        reason: `Card was modified by another user (v${card.version}), but applying as last-write-wins with new position`,
      };
    }

    const winnerOp = recentMoves[recentMoves.length - 1];
    const winnerUserId = winnerOp.userId;

    if (winnerUserId === op.userId) {
      card.columnId = op.payload.toColumnId;
      card.position = op.payload.position;
      card.updatedAt = Date.now();
      card.version++;

      return {
        strategy: 'merge',
        winner: op.userId,
        reason: 'Same user moving same card, latest move wins',
      };
    }

    if (op.payload.toColumnId !== card.columnId) {
      card.columnId = op.payload.toColumnId;
      card.position = op.payload.position;
      card.updatedAt = Date.now();
      card.version++;

      return {
        strategy: 'last_write_wins',
        winner: op.userId,
        loser: winnerUserId,
        reason: `Two users moved card to different columns. ${op.userId} wins (latest). Card ends up in column ${op.payload.toColumnId}`,
      };
    }

    card.position = op.payload.position;
    card.updatedAt = Date.now();
    card.version++;

    return {
      strategy: 'merge',
      winner: op.userId,
      reason: `Both users moved card to same column. Positions merged using fractional indexing. Card placed at position ${op.payload.position}`,
    };
  }

  private applyColumnCreate(board: Board, op: Operation): OpResult {
    if (op.type !== 'column.create') return { success: false, error: 'Type mismatch' };

    const column: Column = {
      id: op.payload.columnId,
      boardId: op.boardId,
      name: op.payload.name,
      position: op.payload.position,
      createdAt: op.timestamp,
      updatedAt: op.timestamp,
    };

    board.columns.set(column.id, column);

    const compensatingOp: Operation = {
      id: uuidv4(),
      type: 'column.delete',
      boardId: op.boardId,
      userId: op.userId,
      timestamp: Date.now(),
      seq: 0,
      payload: { columnId: column.id },
    };

    this.pushUndo(board.id, op.id, op.userId, compensatingOp);

    return { success: true, operation: op };
  }

  private applyColumnUpdate(board: Board, op: Operation): OpResult {
    if (op.type !== 'column.update') return { success: false, error: 'Type mismatch' };

    const column = board.columns.get(op.payload.columnId);
    if (!column) return { success: false, error: 'Column not found' };

    const compensatingOp: Operation = {
      id: uuidv4(),
      type: 'column.update',
      boardId: op.boardId,
      userId: op.userId,
      timestamp: Date.now(),
      seq: 0,
      payload: {
        columnId: column.id,
        name: column.name,
      },
    };

    if (op.payload.name !== undefined) column.name = op.payload.name;
    column.updatedAt = Date.now();

    this.pushUndo(board.id, op.id, op.userId, compensatingOp);

    return { success: true, operation: op };
  }

  private applyColumnDelete(board: Board, op: Operation): OpResult {
    if (op.type !== 'column.delete') return { success: false, error: 'Type mismatch' };

    const column = board.columns.get(op.payload.columnId);
    if (!column) return { success: false, error: 'Column not found' };

    const compensatingOp: Operation = {
      id: uuidv4(),
      type: 'column.create',
      boardId: op.boardId,
      userId: op.userId,
      timestamp: Date.now(),
      seq: 0,
      payload: {
        columnId: column.id,
        name: column.name,
        position: column.position,
      },
    };

    board.columns.delete(op.payload.columnId);

    const cardsInColumn = Array.from(board.cards.values()).filter(
      (c) => c.columnId === op.payload.columnId
    );
    for (const card of cardsInColumn) {
      board.cards.delete(card.id);
    }

    this.pushUndo(board.id, op.id, op.userId, compensatingOp);

    return { success: true, operation: op };
  }

  private applyColumnReorder(board: Board, op: Operation): OpResult {
    if (op.type !== 'column.reorder') return { success: false, error: 'Type mismatch' };

    const column = board.columns.get(op.payload.columnId);
    if (!column) return { success: false, error: 'Column not found' };

    const compensatingOp: Operation = {
      id: uuidv4(),
      type: 'column.reorder',
      boardId: op.boardId,
      userId: op.userId,
      timestamp: Date.now(),
      seq: 0,
      payload: {
        columnId: column.id,
        position: column.position,
      },
    };

    column.position = op.payload.position;
    column.updatedAt = Date.now();

    this.pushUndo(board.id, op.id, op.userId, compensatingOp);

    return { success: true, operation: op };
  }

  private pushUndo(
    boardId: string,
    opId: string,
    userId: string,
    compensatingOp: Operation
  ): void {
    const stack = this.undoStacks.get(boardId);
    if (!stack) return;

    stack.push({
      opId,
      userId,
      compensatingOp,
      timestamp: Date.now(),
      undone: false,
    });
  }

  undo(boardId: string, userId: string): OpResult {
    const stack = this.undoStacks.get(boardId);
    if (!stack) return { success: false, error: 'Board not found' };

    for (let i = stack.length - 1; i >= 0; i--) {
      const entry = stack[i];
      if (!entry.undone && entry.userId === userId) {
        entry.undone = true;

        const board = this.boards.get(boardId);
        if (!board) return { success: false, error: 'Board not found' };

        const seq = this.getNextSeq(boardId);
        const compensatingOp: Operation = {
          ...entry.compensatingOp,
          seq,
          timestamp: Date.now(),
        };

        const innerResult = this.applyOpInternal(board, compensatingOp);
        if (innerResult.success) {
          board.version++;
          board.updatedAt = Date.now();
          compensatingOp.seq = seq;
          this.appendOp(boardId, compensatingOp);
        }

        return {
          success: innerResult.success,
          operation: compensatingOp,
          error: innerResult.error,
        };
      }
    }

    return { success: false, error: 'No operations to undo' };
  }

  private applyOpInternal(board: Board, op: Operation): OpResult {
    switch (op.type) {
      case 'card.create': {
        const card: Card = {
          id: op.payload.cardId,
          boardId: op.boardId,
          columnId: op.payload.columnId,
          title: op.payload.title,
          description: op.payload.description,
          position: op.payload.position,
          createdBy: op.userId,
          createdAt: op.timestamp,
          updatedAt: op.timestamp,
          version: 1,
        };
        board.cards.set(card.id, card);
        return { success: true };
      }
      case 'card.update': {
        const card = board.cards.get(op.payload.cardId);
        if (!card) return { success: false, error: 'Card not found' };
        if (op.payload.title !== undefined) card.title = op.payload.title;
        if (op.payload.description !== undefined) card.description = op.payload.description;
        card.updatedAt = Date.now();
        return { success: true };
      }
      case 'card.delete': {
        board.cards.delete(op.payload.cardId);
        return { success: true };
      }
      case 'card.move': {
        const card = board.cards.get(op.payload.cardId);
        if (!card) return { success: false, error: 'Card not found' };
        card.columnId = op.payload.toColumnId;
        card.position = op.payload.position;
        card.updatedAt = Date.now();
        card.version++;
        return { success: true };
      }
      case 'column.create': {
        const column: Column = {
          id: op.payload.columnId,
          boardId: op.boardId,
          name: op.payload.name,
          position: op.payload.position,
          createdAt: op.timestamp,
          updatedAt: op.timestamp,
        };
        board.columns.set(column.id, column);
        return { success: true };
      }
      case 'column.update': {
        const column = board.columns.get(op.payload.columnId);
        if (!column) return { success: false, error: 'Column not found' };
        if (op.payload.name !== undefined) column.name = op.payload.name;
        column.updatedAt = Date.now();
        return { success: true };
      }
      case 'column.delete': {
        board.columns.delete(op.payload.columnId);
        return { success: true };
      }
      case 'column.reorder': {
        const column = board.columns.get(op.payload.columnId);
        if (!column) return { success: false, error: 'Column not found' };
        column.position = op.payload.position;
        column.updatedAt = Date.now();
        return { success: true };
      }
      default:
        return { success: false, error: 'Unknown operation type' };
    }
  }

  getMemberRole(boardId: string, userId: string): Role | null {
    const board = this.boards.get(boardId);
    if (!board) return null;
    const member = board.members.get(userId);
    return member ? member.role : null;
  }

  addMember(boardId: string, userId: string, role: Role): boolean {
    const board = this.boards.get(boardId);
    if (!board) return false;
    board.members.set(userId, {
      userId,
      role,
      joinedAt: Date.now(),
    });
    return true;
  }

  removeMember(boardId: string, userId: string): boolean {
    const board = this.boards.get(boardId);
    if (!board) return false;
    return board.members.delete(userId);
  }
}
