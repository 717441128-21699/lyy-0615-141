export type Role = 'owner' | 'editor' | 'viewer';

export interface User {
  id: string;
  name: string;
  role: Role;
}

export interface BoardMember {
  userId: string;
  role: Role;
  joinedAt: number;
}

export interface Column {
  id: string;
  boardId: string;
  name: string;
  position: string;
  createdAt: number;
  updatedAt: number;
}

export interface Card {
  id: string;
  boardId: string;
  columnId: string;
  title: string;
  description: string;
  position: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export interface Board {
  id: string;
  name: string;
  columns: Map<string, Column>;
  cards: Map<string, Card>;
  members: Map<string, BoardMember>;
  createdAt: number;
  updatedAt: number;
  version: number;
}

export type OpType =
  | 'card.create'
  | 'card.update'
  | 'card.delete'
  | 'card.move'
  | 'column.create'
  | 'column.update'
  | 'column.delete'
  | 'column.reorder';

export interface BaseOp {
  id: string;
  type: OpType;
  boardId: string;
  userId: string;
  timestamp: number;
  seq: number;
}

export interface CardCreateOp extends BaseOp {
  type: 'card.create';
  payload: {
    cardId: string;
    columnId: string;
    title: string;
    description: string;
    position: string;
  };
}

export interface CardUpdateOp extends BaseOp {
  type: 'card.update';
  payload: {
    cardId: string;
    title?: string;
    description?: string;
  };
}

export interface CardDeleteOp extends BaseOp {
  type: 'card.delete';
  payload: {
    cardId: string;
  };
}

export interface CardMoveOp extends BaseOp {
  type: 'card.move';
  payload: {
    cardId: string;
    fromColumnId: string;
    toColumnId: string;
    position: string;
    expectedVersion: number;
  };
}

export interface ColumnCreateOp extends BaseOp {
  type: 'column.create';
  payload: {
    columnId: string;
    name: string;
    position: string;
  };
}

export interface ColumnUpdateOp extends BaseOp {
  type: 'column.update';
  payload: {
    columnId: string;
    name?: string;
  };
}

export interface ColumnDeleteOp extends BaseOp {
  type: 'column.delete';
  payload: {
    columnId: string;
  };
}

export interface ColumnReorderOp extends BaseOp {
  type: 'column.reorder';
  payload: {
    columnId: string;
    position: string;
  };
}

export type Operation =
  | CardCreateOp
  | CardUpdateOp
  | CardDeleteOp
  | CardMoveOp
  | ColumnCreateOp
  | ColumnUpdateOp
  | ColumnDeleteOp
  | ColumnReorderOp;

export interface OpResult {
  success: boolean;
  operation?: Operation;
  conflictResolution?: ConflictResolution;
  error?: string;
}

export interface ConflictResolution {
  strategy: 'last_write_wins' | 'merge' | 'reject';
  winner: string;
  loser?: string;
  reason: string;
  compensatedOp?: Operation;
}

export interface UndoEntry {
  opId: string;
  userId: string;
  compensatingOp: Operation;
  timestamp: number;
  undone: boolean;
}

export interface WSMessage {
  type: 'op' | 'sync' | 'undo' | 'error' | 'board_state' | 'ack' | 'presence';
  payload: any;
}

export interface ClientState {
  ws: any;
  userId: string;
  boardId: string | null;
  lastSeq: number;
  connectedAt: number;
}

export interface BoardSnapshot {
  id: string;
  name: string;
  columns: Column[];
  cards: Card[];
  members: BoardMember[];
  version: number;
  lastSeq: number;
}
