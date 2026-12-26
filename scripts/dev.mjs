// The server with reload and Vite side by side. Open the address Vite prints.
import { spawn } from 'node:child_process';

const run = (command, args) => spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
const children = [run('npx', ['tsx', 'watch', 'src/server/index.ts']), run('npx', ['vite'])];
const stop = () => children.forEach((c) => c.kill());
children.forEach((c) => c.on('exit', stop));
process.on('SIGINT', stop);
