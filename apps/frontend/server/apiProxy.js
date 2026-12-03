import { createProxyMiddleware } from 'http-proxy-middleware';

export function mountApiProxy(app, appBasePath, target, backendApiBasePath) {
  app.use(`${appBasePath}/api`, createProxyMiddleware({
    target,
    changeOrigin: true,
    // Express strips the public mount path before the proxy sees the request.
    pathRewrite: (path) => `${backendApiBasePath}${path}`,
  }));
}
