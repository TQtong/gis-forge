// 独立的 DedicatedWorker 入口，始终由 WorkerPool 创建，不从公共入口导入。
import { installWorkerOnMessageHandler } from './worker-entry.ts';

installWorkerOnMessageHandler();
