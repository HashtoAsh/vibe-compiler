#!/usr/bin/env node
'use strict';

/**
 * 言译（Vibe Compiler）纯标准库本地 HTTP 服务
 * - 零第三方依赖，仅使用 Node 内置模块
 * - 严格绑定 127.0.0.1（不暴露到局域网）
 * - 精确 Map 白名单静态资源路由（免疫目录穿越）
 * - 仅用 execFile 打开浏览器（禁止 exec 命令拼接）
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const compiler = require('./engine/compiler.js');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 8766;
const MAX_BODY_BYTES = 64 * 1024; // 64KB
const VALID_MODES = new Set(['auto', 'game', 'frontend', 'general', 'debug']);
const VALID_AUTONOMY = new Set(['plan', 'balanced', 'ship']);
const VALID_FEEL_OVERRIDES = new Set(['default', 'subtle', 'strong', 'ignore']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const ROOT_DIR = __dirname;
const WEB_DIR = path.join(ROOT_DIR, 'web');
const ENGINE_DIR = path.join(ROOT_DIR, 'engine');
const VENDOR_DIR = path.join(WEB_DIR, 'vendor');

// 精确白名单静态文件映射（杜绝任何路径穿越）
const STATIC_ROUTES = new Map([
  ['/', { file: path.join(WEB_DIR, 'index.html'), contentType: 'text/html; charset=utf-8' }],
  ['/index.html', { file: path.join(WEB_DIR, 'index.html'), contentType: 'text/html; charset=utf-8' }],
  ['/style.css', { file: path.join(WEB_DIR, 'style.css'), contentType: 'text/css; charset=utf-8' }],
  ['/app.js', { file: path.join(WEB_DIR, 'app.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/favicon.svg', { file: path.join(WEB_DIR, 'favicon.svg'), contentType: 'image/svg+xml; charset=utf-8' }],
  ['/engine/compiler.js', { file: path.join(ENGINE_DIR, 'compiler.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/vibe-boot.js', { file: path.join(WEB_DIR, 'vibe-boot.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/vendor/vibe-hud.js', { file: path.join(VENDOR_DIR, 'vibe-hud.js'), contentType: 'application/javascript; charset=utf-8' }],
  ['/vendor/page-optometrist.js', { file: path.join(VENDOR_DIR, 'page-optometrist.js'), contentType: 'application/javascript; charset=utf-8' }],
]);

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
});

function validatePort(rawValue, sourceLabel) {
  const str = String(rawValue === undefined || rawValue === null ? '' : rawValue).trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid port from ${sourceLabel}: "${str}" (expected integer 1-65535)`);
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num < 1 || num > 65535) {
    throw new Error(`Port out of range from ${sourceLabel}: ${num} (expected 1-65535)`);
  }
  return num;
}

function parseArgs(argv, env) {
  const args = Array.isArray(argv) ? argv : [];
  const envObj = env && typeof env === 'object' ? env : process.env;

  let cliPort = null;
  let noOpen = false;
  let help = false;
  let version = false;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--help' || token === '-h') {
      help = true;
    } else if (token === '--version' || token === '-v') {
      version = true;
    } else if (token === '--no-open') {
      noOpen = true;
    } else if (token === '--port' || token === '-p') {
      if (i + 1 >= args.length || args[i + 1].startsWith('-')) {
        throw new Error('Missing value for --port');
      }
      cliPort = validatePort(args[i + 1], 'CLI --port');
      i += 1;
    } else if (token.startsWith('--port=')) {
      cliPort = validatePort(token.slice('--port='.length), 'CLI --port');
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  let port = DEFAULT_PORT;
  if (cliPort !== null) {
    port = cliPort;
  } else if (envObj && envObj.VIBE_COMPILER_PORT !== undefined && String(envObj.VIBE_COMPILER_PORT).trim() !== '') {
    port = validatePort(envObj.VIBE_COMPILER_PORT, 'VIBE_COMPILER_PORT');
  }

  return {
    host: HOST,
    port: port,
    noOpen: noOpen,
    help: help,
    version: version,
  };
}

function sendJson(res, statusCode, payload, extraHeaders) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers = Object.assign(
    {},
    SECURITY_HEADERS,
    {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
    },
    extraHeaders || {}
  );
  res.writeHead(statusCode, headers);
  res.end(body);
}

function sendMethodNotAllowed(res, allowMethods) {
  sendJson(
    res,
    405,
    { error: 'Method Not Allowed', allow: allowMethods },
    { Allow: allowMethods }
  );
}

function sendStaticFile(req, res, entry) {
  fs.readFile(entry.file, function (err, data) {
    if (err) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    const headers = Object.assign({}, SECURITY_HEADERS, {
      'Content-Type': entry.contentType,
      'Content-Length': String(data.length),
    });
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
  });
}

function readJsonBody(req, maxBytes) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', function (chunk) {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        req.pause();
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', function () {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed);
      } catch (_e) {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', function (err) {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function hasPathTraversalToken(rawUrl) {
  const pathPart = String(rawUrl || '').split('?')[0];
  if (pathPart.indexOf('..') !== -1 || pathPart.indexOf('\\') !== -1) {
    return true;
  }
  const lower = pathPart.toLowerCase();
  if (lower.indexOf('%2e') !== -1 || lower.indexOf('%2f') !== -1 || lower.indexOf('%5c') !== -1) {
    return true;
  }
  return false;
}

function createServer() {
  return http.createServer(async function (req, res) {
    const rawUrl = typeof req.url === 'string' ? req.url : '';
    const method = req.method || 'GET';

    // 入口校验：拒绝非 "/" 开头或 "//" 开头的异常请求 URL
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
      sendJson(res, 400, { error: 'Invalid request URL' });
      return;
    }

    // 第一道防线：拦截任何编码或明文路径穿越特征
    if (hasPathTraversalToken(rawUrl)) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }

    let pathname;
    try {
      const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
      pathname = parsedUrl.pathname;
    } catch (_e) {
      sendJson(res, 400, { error: 'Malformed URL' });
      return;
    }

    // API: GET /api/health
    if (pathname === '/api/health') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendMethodNotAllowed(res, 'GET, HEAD');
        return;
      }
      const payload = {
        ok: true,
        service: 'c-vibe-compiler',
        version: compiler.VERSION,
        host: HOST,
      };
      if (method === 'HEAD') {
        const body = Buffer.from(JSON.stringify(payload), 'utf8');
        res.writeHead(200, Object.assign({}, SECURITY_HEADERS, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(body.length),
        }));
        res.end();
      } else {
        sendJson(res, 200, payload);
      }
      return;
    }

    // API: GET /api/meta
    if (pathname === '/api/meta') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendMethodNotAllowed(res, 'GET, HEAD');
        return;
      }
      if (method === 'HEAD') {
        const body = Buffer.from(JSON.stringify(compiler.META), 'utf8');
        res.writeHead(200, Object.assign({}, SECURITY_HEADERS, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(body.length),
        }));
        res.end();
      } else {
        sendJson(res, 200, compiler.META);
      }
      return;
    }

    // API: POST /api/compile
    if (pathname === '/api/compile') {
      if (method !== 'POST') {
        sendMethodNotAllowed(res, 'POST');
        return;
      }
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        sendJson(res, 415, { error: 'Unsupported Media Type: Content-Type must include application/json' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req, MAX_BODY_BYTES);
      } catch (err) {
        const code = err && err.statusCode ? err.statusCode : 400;
        if (code === 413) {
          res.once('finish', function () {
            req.destroy();
          });
          sendJson(res, 413, { error: 'Payload too large (max 64KB)' }, { Connection: 'close' });
        } else {
          sendJson(res, code, { error: 'Invalid JSON body' });
        }
        return;
      }

      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { error: 'Request body must be a JSON object' });
        return;
      }
      if (typeof body.text !== 'string' || body.text.trim().length === 0) {
        sendJson(res, 400, { error: 'Field "text" must be a non-empty string' });
        return;
      }
      const mode = body.mode === undefined ? 'auto' : body.mode;
      if (typeof mode !== 'string' || !VALID_MODES.has(mode)) {
        sendJson(res, 400, { error: `Invalid mode "${String(mode)}". Allowed: auto, game, frontend, general, debug` });
        return;
      }
      if (body.resolutions !== undefined && (typeof body.resolutions !== 'object' || body.resolutions === null || Array.isArray(body.resolutions))) {
        sendJson(res, 400, { error: 'Field "resolutions" must be an object when provided' });
        return;
      }

      const autonomy = body.autonomy === undefined ? 'balanced' : body.autonomy;
      if (typeof autonomy !== 'string' || !VALID_AUTONOMY.has(autonomy)) {
        sendJson(res, 400, { error: `Invalid autonomy "${String(autonomy)}". Allowed: plan, balanced, ship` });
        return;
      }

      let restoredReversals;
      if (body.restoredReversals !== undefined) {
        if (!Array.isArray(body.restoredReversals) || body.restoredReversals.length > 50) {
          sendJson(res, 400, { error: 'Field "restoredReversals" must be an array with at most 50 items' });
          return;
        }
        restoredReversals = [];
        for (let i = 0; i < body.restoredReversals.length; i += 1) {
          const item = body.restoredReversals[i];
          if (typeof item !== 'string' || item.length > 200) {
            sendJson(res, 400, { error: 'Each item in "restoredReversals" must be a string with length <= 200' });
            return;
          }
          restoredReversals.push(item);
        }
      }

      let feelOverrides;
      if (body.feelOverrides !== undefined) {
        if (typeof body.feelOverrides !== 'object' || body.feelOverrides === null || Array.isArray(body.feelOverrides)) {
          sendJson(res, 400, { error: 'Field "feelOverrides" must be a plain object when provided' });
          return;
        }
        const keys = Object.keys(body.feelOverrides);
        if (keys.length > 50) {
          sendJson(res, 400, { error: 'Field "feelOverrides" must have at most 50 keys' });
          return;
        }
        feelOverrides = Object.create(null);
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          if (DANGEROUS_KEYS.has(k)) continue;
          const v = body.feelOverrides[k];
          if (typeof v !== 'string' || !VALID_FEEL_OVERRIDES.has(v)) {
            sendJson(res, 400, { error: `Invalid feelOverrides value for "${k}". Allowed: default, subtle, strong, ignore` });
            return;
          }
          feelOverrides[k] = v;
        }
      }

      const result = compiler.compile(body.text, {
        mode: mode,
        resolutions: body.resolutions,
        autonomy: autonomy,
        restoredReversals: restoredReversals,
        feelOverrides: feelOverrides,
      });
      sendJson(res, 200, result);
      return;
    }

    // 精确白名单静态资源
    if (STATIC_ROUTES.has(pathname)) {
      if (method !== 'GET' && method !== 'HEAD') {
        sendMethodNotAllowed(res, 'GET, HEAD');
        return;
      }
      sendStaticFile(req, res, STATIC_ROUTES.get(pathname));
      return;
    }

    // 其余一律 404
    sendJson(res, 404, { error: 'Not Found' });
  });
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }, function () {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], function () {});
  } else {
    execFile('xdg-open', [url], function () {});
  }
}

function printHelp() {
  console.log([
    `言译｜口喷到 Agent 高熵指令编译器 v${compiler.VERSION}`,
    '',
    '用法:',
    '  node server.js [选项]',
    '',
    '选项:',
    `  --port <N>, --port=<N>, -p <N>  指定监听端口（优先级：CLI > VIBE_COMPILER_PORT > ${DEFAULT_PORT}）`,
    '  --no-open                       启动后不自动打开浏览器',
    '  --help, -h                      显示帮助信息',
    '  --version, -v                   显示版本号',
    '',
    '安全说明: 服务严格仅监听 127.0.0.1 本地回环地址。',
  ].join('\n'));
}

if (require.main === module) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(`[言译] 参数错误: ${err.message}`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.version) {
    console.log(compiler.VERSION);
    process.exit(0);
  }

  const server = createServer();
  server.on('error', function (err) {
    console.error(`[言译] 服务启动失败 (${opts.host}:${opts.port}): ${err.message}`);
    process.exit(1);
  });

  server.listen(opts.port, opts.host, function () {
    const url = `http://${opts.host}:${opts.port}/`;
    console.log(`[言译] 本地编译服务已就绪: ${url}`);
    console.log('[言译] 按 Ctrl+C 停止服务（也可直接双击 web/index.html 纯离线使用）');
    if (!opts.noOpen) {
      openBrowser(url);
    }
  });
}

module.exports = {
  createServer: createServer,
  parseArgs: parseArgs,
};
