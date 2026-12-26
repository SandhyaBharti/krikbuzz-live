import { defineConfig, loadEnv } from 'vite';
import { resolveDeploymentUrls } from './src/config/deploymentUrls.js'; import react from '@vitejs/plugin-react'; import tailwindcss from '@tailwindcss/vite';
export default defineConfig(({ command, mode }) => {
  if (command === 'build') resolveDeploymentUrls(loadEnv(mode, process.cwd(), 'VITE_'), true);
  return { plugins: [react(), tailwindcss()], server: { port: 5173 } };
});
