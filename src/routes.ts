import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { BoardStore } from './board-store';
import { PermissionManager } from './permissions';
import { ConnectionManager } from './connection-manager';
import { generatePositionBetween, comparePositions } from './fractional-index';

export function createRouter(
  boardStore: BoardStore,
  permManager: PermissionManager,
  connManager: ConnectionManager
): Router {
  const router = Router();

  router.post('/boards', (req: Request, res: Response) => {
    const { name, userId } = req.body;
    if (!name || !userId) {
      res.status(400).json({ error: 'name and userId are required' });
      return;
    }

    const boardId = uuidv4();
    const board = boardStore.createBoard(boardId, name, userId);

    res.status(201).json({
      id: board.id,
      name: board.name,
      createdAt: board.createdAt,
    });
  });

  router.get('/boards/:boardId', (req: Request, res: Response) => {
    const { boardId } = req.params;
    const userId = req.query.userId as string;

    if (!userId) {
      res.status(400).json({ error: 'userId query parameter is required' });
      return;
    }

    if (!permManager.canView(boardId, userId)) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const snapshot = boardStore.getBoardSnapshot(boardId);
    if (!snapshot) {
      res.status(404).json({ error: 'Board not found' });
      return;
    }

    res.json(snapshot);
  });

  router.get('/boards/:boardId/history', (req: Request, res: Response) => {
    const { boardId } = req.params;
    const userId = req.query.userId as string;
    const sinceSeq = parseInt(req.query.sinceSeq as string) || 0;

    if (!userId) {
      res.status(400).json({ error: 'userId query parameter is required' });
      return;
    }

    if (!permManager.canView(boardId, userId)) {
      res.status(403).json({ error: 'Access denied' });
      return;
    }

    const ops = boardStore.getOpsSince(boardId, sinceSeq);
    res.json({ operations: ops, count: ops.length });
  });

  router.post('/boards/:boardId/members', (req: Request, res: Response) => {
    const { boardId } = req.params;
    const { requesterId, userId, role } = req.body;

    if (!requesterId || !userId || !role) {
      res.status(400).json({ error: 'requesterId, userId, and role are required' });
      return;
    }

    if (!permManager.canChangeRole(boardId, requesterId, userId, role)) {
      res.status(403).json({ error: 'Only owners can manage members' });
      return;
    }

    const success = boardStore.addMember(boardId, userId, role);
    if (success) {
      res.status(201).json({ boardId, userId, role });
    } else {
      res.status(404).json({ error: 'Board not found' });
    }
  });

  router.delete('/boards/:boardId/members/:userId', (req: Request, res: Response) => {
    const { boardId, userId } = req.params;
    const requesterId = req.query.requesterId as string;

    if (!requesterId) {
      res.status(400).json({ error: 'requesterId query parameter is required' });
      return;
    }

    if (!permManager.canRemoveMember(boardId, requesterId, userId)) {
      res.status(403).json({ error: 'Only owners can remove members' });
      return;
    }

    const success = boardStore.removeMember(boardId, userId);
    if (success) {
      res.json({ removed: true });
    } else {
      res.status(404).json({ error: 'Member not found' });
    }
  });

  router.get('/boards/:boardId/online', (req: Request, res: Response) => {
    const { boardId } = req.params;
    const users = connManager.getOnlineUsers(boardId);
    res.json({ users });
  });

  router.post('/boards/:boardId/cards', (req: Request, res: Response) => {
    const { boardId } = req.params;
    const { userId, columnId, title, description, beforeCardId, afterCardId } = req.body;

    if (!userId || !columnId || !title) {
      res.status(400).json({ error: 'userId, columnId, and title are required' });
      return;
    }

    if (!permManager.canEdit(boardId, userId)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }

    const snapshot = boardStore.getBoardSnapshot(boardId);
    if (!snapshot) {
      res.status(404).json({ error: 'Board not found' });
      return;
    }

    let before: string | null = null;
    let after: string | null = null;

    const colCards = snapshot.cards
      .filter((c) => c.columnId === columnId)
      .sort((a, b) => comparePositions(a.position, b.position));

    if (beforeCardId) {
      const idx = colCards.findIndex((c) => c.id === beforeCardId);
      before = idx >= 0 ? colCards[idx].position : null;
      after = idx + 1 < colCards.length ? colCards[idx + 1].position : null;
    } else if (afterCardId) {
      const idx = colCards.findIndex((c) => c.id === afterCardId);
      after = idx >= 0 ? colCards[idx].position : null;
      before = idx - 1 >= 0 ? colCards[idx - 1].position : null;
    } else {
      before = colCards.length > 0 ? colCards[colCards.length - 1].position : null;
      after = null;
    }

    const position = generatePositionBetween(before, after);

    const seq = boardStore.getNextSeq(boardId);
    const op = {
      id: uuidv4(),
      type: 'card.create' as const,
      boardId,
      userId,
      timestamp: Date.now(),
      seq,
      payload: {
        cardId: uuidv4(),
        columnId,
        title,
        description: description || '',
        position,
      },
    };

    const result = boardStore.applyOp(op);

    if (result.success) {
      connManager.broadcastToBoard(boardId, {
        type: 'op',
        payload: { operation: result.operation },
      });
      res.status(201).json(result.operation!.payload);
    } else {
      res.status(400).json({ error: result.error });
    }
  });

  router.put('/boards/:boardId/cards/:cardId/move', (req: Request, res: Response) => {
    const { boardId, cardId } = req.params;
    const { userId, toColumnId, beforeCardId, afterCardId } = req.body;

    if (!userId || !toColumnId) {
      res.status(400).json({ error: 'userId and toColumnId are required' });
      return;
    }

    if (!permManager.canEdit(boardId, userId)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }

    const snapshot = boardStore.getBoardSnapshot(boardId);
    if (!snapshot) {
      res.status(404).json({ error: 'Board not found' });
      return;
    }

    const card = snapshot.cards.find((c) => c.id === cardId);
    if (!card) {
      res.status(404).json({ error: 'Card not found' });
      return;
    }

    const colCards = snapshot.cards
      .filter((c) => c.columnId === toColumnId && c.id !== cardId)
      .sort((a, b) => comparePositions(a.position, b.position));

    let before: string | null = null;
    let after: string | null = null;

    if (beforeCardId) {
      const idx = colCards.findIndex((c) => c.id === beforeCardId);
      before = idx >= 0 ? colCards[idx].position : null;
      after = idx + 1 < colCards.length ? colCards[idx + 1].position : null;
    } else if (afterCardId) {
      const idx = colCards.findIndex((c) => c.id === afterCardId);
      after = idx >= 0 ? colCards[idx].position : null;
      before = idx - 1 >= 0 ? colCards[idx - 1].position : null;
    } else {
      before = colCards.length > 0 ? colCards[colCards.length - 1].position : null;
      after = null;
    }

    const position = generatePositionBetween(before, after);

    const seq = boardStore.getNextSeq(boardId);
    const op = {
      id: uuidv4(),
      type: 'card.move' as const,
      boardId,
      userId,
      timestamp: Date.now(),
      seq,
      payload: {
        cardId,
        fromColumnId: card.columnId,
        toColumnId,
        position,
        expectedVersion: card.version,
      },
    };

    const result = boardStore.applyOp(op);

    if (result.success) {
      connManager.broadcastToBoard(boardId, {
        type: 'op',
        payload: {
          operation: result.operation,
          conflictResolution: result.conflictResolution || null,
        },
      });
      res.json({
        success: true,
        position,
        conflictResolution: result.conflictResolution,
      });
    } else {
      res.status(409).json({
        error: result.error,
        conflictResolution: result.conflictResolution,
      });
    }
  });

  router.post('/boards/:boardId/undo', (req: Request, res: Response) => {
    const { boardId } = req.params;
    const { userId } = req.body;

    if (!userId) {
      res.status(400).json({ error: 'userId is required' });
      return;
    }

    if (!permManager.canEdit(boardId, userId)) {
      res.status(403).json({ error: 'Permission denied' });
      return;
    }

    const result = boardStore.undo(boardId, userId);

    if (result.success) {
      connManager.broadcastToBoard(boardId, {
        type: 'undo',
        payload: { operation: result.operation, undoneBy: userId },
      });
      res.json({ success: true, operation: result.operation });
    } else {
      res.status(400).json({ error: result.error });
    }
  });

  return router;
}
