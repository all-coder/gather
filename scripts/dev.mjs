import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const children = new Set()
const groups = new Set()
let stopping = false
let exitCode = 0
let shutdownTimer
let drainTimer

function terminate(pid, signal) {
  try {
    process.kill(-pid, signal)
  } catch (error) {
    if (error.code !== 'ESRCH') console.error('Gather could not stop a development process:', error.message)
  }
}

function finishShutdown() {
  for (const pid of groups) {
    try {
      process.kill(-pid, 0)
    } catch (error) {
      if (error.code === 'ESRCH') groups.delete(pid)
    }
  }
  if (children.size || groups.size) return
  clearTimeout(shutdownTimer)
  clearInterval(drainTimer)
  process.exitCode = exitCode
}

function stop(code, signal = 'SIGTERM') {
  if (stopping) return
  stopping = true
  exitCode = code
  for (const pid of groups) terminate(pid, signal)
  shutdownTimer = setTimeout(() => {
    for (const pid of groups) terminate(pid, 'SIGKILL')
    clearInterval(drainTimer)
    process.exitCode = exitCode
  }, 8000)
  drainTimer = setInterval(finishShutdown, 100)
  finishShutdown()
}

function launch(args, env = {}) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: { ...process.env, ...env },
    detached: true,
    stdio: 'inherit'
  })
  children.add(child)
  if (child.pid) groups.add(child.pid)
  child.on('error', (error) => {
    console.error('Gather development process failed:', error.message)
    stop(1)
  })
  child.on('close', (code) => {
    if (!stopping) stop(code ?? 1)
    children.delete(child)
    finishShutdown()
  })
}

process.on('SIGINT', () => stop(0, 'SIGINT'))
process.on('SIGTERM', () => stop(0))
launch(['--env-file-if-exists=.env', '--watch', 'src/server/index.ts', '--dev'], { NODE_ENV: 'development' })
if (!stopping) launch(['node_modules/vite/bin/vite.js'], { NODE_ENV: 'development' })
