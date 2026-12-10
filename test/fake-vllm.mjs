/**
 * Standalone fake Anthropic-compatible vLLM endpoint for manual integration
 * checks against a live DSH instance.
 *
 * Run: node test/fake-vllm.mjs [port] [logFile]
 * Serves GET /v1/models and POST /v1/messages (SSE).
 */
import http from 'node:http'
import fs from 'node:fs'

const port = Number(process.argv[2] ?? 18111)
const logFile = process.argv[3]

const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    if (logFile !== undefined) {
      fs.appendFileSync(logFile, JSON.stringify({ method: req.method, url: req.url, body }) + '\n')
    }
    if (req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'fake-model' }, { id: 'fake-model-2' }] }))
      return
    }
    if (req.url.endsWith('/messages')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      send('message_start', { type: 'message_start', message: { id: 'msg_fake', usage: { input_tokens: 7 } } })
      send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      for (const text of ['echo:', ' live']) {
        send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
      }
      send('content_block_stop', { type: 'content_block_stop', index: 0 })
      send('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } })
      send('message_stop', { type: 'message_stop' })
      res.end()
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not found' }))
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log('fake vllm on http://127.0.0.1:' + port + '/v1')
})
