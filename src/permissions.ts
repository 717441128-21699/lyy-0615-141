import { BoardStore } from './board-store';
import { Role } from './types';

export class PermissionManager {
  private boardStore: BoardStore;

  constructor(boardStore: BoardStore) {
    this.boardStore = boardStore;
  }

  canView(boardId: string, userId: string): boolean {
    const role = this.boardStore.getMemberRole(boardId, userId);
    return role !== null;
  }

  canEdit(boardId: string, userId: string): boolean {
    const role = this.boardStore.getMemberRole(boardId, userId);
    return role === 'owner' || role === 'editor';
  }

  canAdmin(boardId: string, userId: string): boolean {
    const role = this.boardStore.getMemberRole(boardId, userId);
    return role === 'owner';
  }

  canChangeRole(boardId: string, requesterId: string, targetUserId: string, newRole: Role): boolean {
    if (!this.canAdmin(boardId, requesterId)) return false;
    if (requesterId === targetUserId) return false;
    return true;
  }

  canRemoveMember(boardId: string, requesterId: string, targetUserId: string): boolean {
    if (!this.canAdmin(boardId, requesterId)) return false;
    const targetRole = this.boardStore.getMemberRole(boardId, targetUserId);
    if (targetRole === 'owner') return false;
    return true;
  }

  canDeleteBoard(boardId: string, userId: string): boolean {
    return this.canAdmin(boardId, userId);
  }
}
