import { defineConfig, loadEnv, type PreviewServer, type ViteDevServer } from 'vite';
import { createCesiumImagery } from './server/cesium-imagery.ts';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'path';

/**
 * 只在 HTTP 服务启动时读取本地凭据，生产构建不接触上游服务。
 * @param server Vite 开发或预览服务。
 * @returns 注册在基础路径重写之前的元数据接口。
 * @example configureImagery(server)
 */
function configureImagery(server: ViteDevServer | PreviewServer): void {
    const { base, envDir, mode } = server.config;
    const env = loadEnv(mode, envDir, 'CESIUM_');
    server.middlewares.use(createCesiumImagery({
        base, token: env.CESIUM_ION_TOKEN, proxy: env.CESIUM_HTTPS_PROXY,
    }));
}

export default defineConfig({
    plugins: [react(), tailwindcss(), {
        name: 'cesium-ion-aerial',
        configureServer: configureImagery,
        configurePreviewServer: configureImagery,
    }],
    define: {
        __DEV__: JSON.stringify(true),
    },
    resolve: {
        alias: {
            '@': resolve(__dirname, 'src'),
        },
    },
    server: {
        port: 3010,
        host: true,
    },
});
