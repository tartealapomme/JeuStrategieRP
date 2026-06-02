import http from 'node:http'
import { randomUUID } from 'node:crypto'

const PORT = Number(process.env.PORT ?? 3001)

const games = new Map()

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  })
  response.end(JSON.stringify(body))
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8')
        resolve(raw ? JSON.parse(raw) : {})
      } catch (error) {
        reject(error)
      }
    })
    request.on('error', reject)
  })
}

function normalizePassword(value) {
  if (value === null || value === undefined) return null
  const trimmed = String(value).trim()
  return trimmed.length > 0 ? trimmed : null
}

function passwordMatches(game, provided) {
  if (!game.password) return true
  return normalizePassword(provided) === game.password
}

function mergeSnapshot(existing, incoming) {
  if (!incoming) return existing
  return {
    ...existing,
    ...incoming,
    password: existing.password ?? incoming.password ?? null,
    backgroundImage: incoming.backgroundImage ?? existing.backgroundImage ?? null,
    territories: incoming.territories?.length ? incoming.territories : existing.territories,
    icons: incoming.icons ?? existing.icons,
  }
}

function gameSummary(game) {
  const snapshot = game.snapshot
  return {
    id: game.id,
    name: game.name,
    playerCount: snapshot.playerCount,
    turnNumber: snapshot.turnNumber,
    turnIndex: snapshot.turnIndex,
    requiresPassword: Boolean(game.password),
    gameStarted: Boolean(snapshot.gameStarted),
    createdAt: game.createdAt,
    version: game.version,
  }
}

function gamePayload(game) {
  return {
    gameId: game.id,
    active: true,
    requiresPassword: Boolean(game.password),
    version: game.version,
    snapshot: game.snapshot,
  }
}

function getGame(id) {
  if (!id) return null
  return games.get(id) ?? null
}

function formatPerfDetails(details) {
  if (!details || typeof details !== 'object') return ''
  const entries = Object.entries(details)
  if (entries.length === 0) return ''
  return entries.map(([key, value]) => `${key}=${String(value)}`).join(' ')
}

const server = http.createServer(async (request, response) => {
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {})
    return
  }

  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)

  try {
    if (request.method === 'GET' && url.pathname === '/api/games') {
      sendJson(response, 200, {
        games: [...games.values()].map(gameSummary).sort((a, b) => b.createdAt - a.createdAt),
      })
      return
    }

    if (request.method === 'GET' && url.pathname === '/api/game') {
      const latest = [...games.values()].sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
      if (!latest) {
        sendJson(response, 200, { active: false, requiresPassword: false, version: 0, snapshot: null, gameId: null })
        return
      }
      sendJson(response, 200, { ...gamePayload(latest), active: true })
      return
    }

    const gameRoute = url.pathname.match(/^\/api\/games\/([^/]+)(?:\/(join|end|version))?$/)
    const gameId = gameRoute?.[1] ?? null

    if (request.method === 'GET' && gameId && url.pathname.endsWith('/version')) {
      const game = getGame(gameId)
      if (!game) {
        sendJson(response, 404, { error: 'not_found' })
        return
      }
      sendJson(response, 200, {
        gameId: game.id,
        version: game.version,
        gameStarted: Boolean(game.snapshot.gameStarted),
      })
      return
    }

    if (request.method === 'GET' && gameId && !url.pathname.endsWith('/join')) {
      const game = getGame(gameId)
      if (!game) {
        sendJson(response, 404, { error: 'not_found' })
        return
      }
      sendJson(response, 200, gamePayload(game))
      return
    }

    if (request.method === 'POST' && (url.pathname === '/api/game/launch' || url.pathname === '/api/games/launch')) {
      const body = await readBody(request)
      const password = normalizePassword(body.password)
      const snapshot = body.snapshot
      const name = String(body.name ?? '').trim() || `Partie ${games.size + 1}`
      if (!snapshot || !Array.isArray(snapshot.territories)) {
        sendJson(response, 400, { error: 'invalid_snapshot' })
        return
      }
      const id = randomUUID()
      const game = {
        id,
        name,
        password,
        snapshot: { ...snapshot, password, gameStarted: true },
        createdAt: Date.now(),
        version: 1,
      }
      games.set(id, game)
      sendJson(response, 200, gamePayload(game))
      return
    }

    if (request.method === 'POST' && gameId && url.pathname.endsWith('/join')) {
      const game = getGame(gameId)
      if (!game) {
        sendJson(response, 404, { error: 'no_session' })
        return
      }
      const body = await readBody(request)
      if (!passwordMatches(game, body.password)) {
        sendJson(response, 401, { error: 'wrong_password' })
        return
      }
      sendJson(response, 200, gamePayload(game))
      return
    }

    if (request.method === 'POST' && url.pathname === '/api/game/join') {
      const latest = [...games.values()].sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
      if (!latest) {
        sendJson(response, 404, { error: 'no_session' })
        return
      }
      const body = await readBody(request)
      if (!passwordMatches(latest, body.password)) {
        sendJson(response, 401, { error: 'wrong_password' })
        return
      }
      sendJson(response, 200, gamePayload(latest))
      return
    }

    if (request.method === 'POST' && url.pathname === '/api/perf-log') {
      const body = await readBody(request)
      const label = String(body.label ?? '').trim()
      const durationMs = Number(body.durationMs ?? 0)
      const details = body.details
      if (!label || !Number.isFinite(durationMs)) {
        sendJson(response, 400, { error: 'invalid_perf_payload' })
        return
      }
      const now = new Date().toISOString()
      const line = `[perf][${now}] ${label}: ${durationMs.toFixed(1)}ms`
      const extra = formatPerfDetails(details)
      console.log(extra ? `${line} ${extra}` : line)
      sendJson(response, 200, { ok: true })
      return
    }

    if (request.method === 'PUT' && gameId) {
      const game = getGame(gameId)
      if (!game) {
        sendJson(response, 404, { error: 'no_session' })
        return
      }
      const body = await readBody(request)
      const incomingVersion = Number(body.version ?? 0)
      const snapshot = body.snapshot
      if (!snapshot) {
        sendJson(response, 400, { error: 'invalid_snapshot' })
        return
      }
      if (incomingVersion < game.version) {
        sendJson(response, 409, gamePayload(game))
        return
      }
      game.snapshot = mergeSnapshot(game.snapshot, snapshot)
      game.version = Math.max(game.version + 1, incomingVersion + 1)
      games.set(game.id, game)
      sendJson(response, 200, gamePayload(game))
      return
    }

    if (request.method === 'POST' && gameId && url.pathname.endsWith('/end')) {
      if (!games.has(gameId)) {
        sendJson(response, 404, { error: 'not_found' })
        return
      }
      games.delete(gameId)
      sendJson(response, 200, { ok: true })
      return
    }

    if (request.method === 'DELETE' && gameId) {
      if (!games.has(gameId)) {
        sendJson(response, 404, { error: 'not_found' })
        return
      }
      games.delete(gameId)
      sendJson(response, 200, { ok: true })
      return
    }

    if (request.method === 'PUT' && url.pathname === '/api/game') {
      const latest = [...games.values()].sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
      if (!latest) {
        sendJson(response, 404, { error: 'no_session' })
        return
      }
      const body = await readBody(request)
      const incomingVersion = Number(body.version ?? 0)
      const snapshot = body.snapshot
      if (!snapshot) {
        sendJson(response, 400, { error: 'invalid_snapshot' })
        return
      }
      if (incomingVersion < latest.version) {
        sendJson(response, 409, gamePayload(latest))
        return
      }
      latest.snapshot = mergeSnapshot(latest.snapshot, snapshot)
      latest.version = Math.max(latest.version + 1, incomingVersion + 1)
      games.set(latest.id, latest)
      sendJson(response, 200, gamePayload(latest))
      return
    }

    sendJson(response, 404, { error: 'not_found' })
  } catch {
    sendJson(response, 500, { error: 'server_error' })
  }
})

server.listen(PORT, () => {
  console.log(`JeuStrategie server on http://localhost:${PORT}`)
})
