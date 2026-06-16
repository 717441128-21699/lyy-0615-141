import express from 'express';
import { createServer } from 'http';
import { BoardStore } from './board-store';
import { PermissionManager } from './permissions';
import { ConnectionManager } from './connection-manager';
import { createRouter } from './routes';

const PORT = parseInt(process.env.PORT || '3000', 10);

const app = express();
const server = createServer(app);

app.use(express.json());

const boardStore = new BoardStore();
const permManager = new PermissionManager(boardStore);
const connManager = new ConnectionManager(boardStore, permManager);

server.on('upgrade', (req, socket, head) => {
  const pathname = new URL(req.url || '', `http://${req.headers.host}`).pathname;
  if (pathname === '/ws') {
    connManager.getUpgradeHandler()(req, socket, head);
  } else {
    socket.destroy();
  }
});

app.use('/api', createRouter(boardStore, permManager, connManager));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: Date.now() });
});

const demoBoard = boardStore.createBoard('demo-board', 'Demo Kanban Board', 'user-1');
boardStore.addMember(demoBoard.id, 'user-2', 'editor');
boardStore.addMember(demoBoard.id, 'user-3', 'viewer');

server.listen(PORT, () => {
  console.log(`Kanban collaboration server running on port ${PORT}`);
  console.log(`  REST API:   http://localhost:${PORT}/api`);
  console.log(`  WebSocket:  ws://localhost:${PORT}/ws?userId=<id>&userName=<name>`);
  console.log(`  Demo board: ${demoBoard.id} (owner: user-1, editor: user-2, viewer: user-3)`);
});

export { server, boardStore, connManager };
