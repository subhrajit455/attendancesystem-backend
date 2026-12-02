const http = require('http');
const {
  attachInMemoryMongoose,
  detectTcpLoopbackSupport,
} = require('../../src/utils/inMemoryMongoAdapter');

// Named-pipe HTTP client with supertest-compatible fluent API (.get/.post/.patch/.put/.delete/.set/.send)
let pipeSeq = 0;
function createPipeRequester(app) {
  function buildRequest(method, urlPath) {
    const reqHeaders = {};
    let payload = undefined;

    const chain = {
      set(k, v) {
        reqHeaders[String(k).toLowerCase()] = v;
        return chain;
      },
      send(body) {
        payload = body;
        return chain;
      },
      then(onFulfilled, onRejected) {
        return execute().then(onFulfilled, onRejected);
      },
    };

    async function execute() {
      pipeSeq += 1;
      const pipePath =
        process.platform === 'win32'
          ? `\\\\.\\pipe\\att_http_${process.pid}_${Date.now()}_${pipeSeq}`
          : `/tmp/att_http_${process.pid}_${Date.now()}_${pipeSeq}.sock`;

      const server = http.createServer(app);
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(pipePath, resolve);
      });

      try {
        let bodyBuffer = null;
        if (payload !== undefined) {
          const jsonStr =
            typeof payload === 'string' ? payload : JSON.stringify(payload);
          bodyBuffer = Buffer.from(jsonStr, 'utf8');
          if (!reqHeaders['content-type']) {
            reqHeaders['content-type'] = 'application/json';
          }
          reqHeaders['content-length'] = Buffer.byteLength(bodyBuffer);
        }

        return await new Promise((resolve, reject) => {
          const req = http.request(
            {
              socketPath: pipePath,
              path: urlPath,
              method,
              headers: reqHeaders,
            },
            (res) => {
              const chunks = [];
              res.on('data', (c) => chunks.push(c));
              res.on('end', () => {
                const rawText = Buffer.concat(chunks).toString('utf8');
                let parsedBody = {};
                const ct = String(res.headers['content-type'] || '');
                if (ct.includes('application/json') && rawText) {
                  try {
                    parsedBody = JSON.parse(rawText);
                  } catch {
                    parsedBody = {};
                  }
                }
                resolve({
                  status: res.statusCode,
                  statusCode: res.statusCode,
                  headers: res.headers,
                  text: rawText,
                  body: parsedBody,
                });
              });
            }
          );
          req.on('error', reject);
          if (bodyBuffer) req.write(bodyBuffer);
          req.end();
        });
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    }

    return chain;
  }

  return {
    get: (p) => buildRequest('GET', p),
    post: (p) => buildRequest('POST', p),
    put: (p) => buildRequest('PUT', p),
    patch: (p) => buildRequest('PATCH', p),
    delete: (p) => buildRequest('DELETE', p),
    options: (p) => buildRequest('OPTIONS', p),
  };
}

module.exports = {
  attachInMemoryMongoose,
  detectTcpLoopbackSupport,
  createPipeRequester,
};
