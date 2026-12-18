import { loadConfig } from './config.ts'
import { start } from './server.ts'

start(loadConfig()).then(
  (running) => {
    console.log(`quiz-api listening on :${running.port}`)
    const shutdown = () => void running.stop().then(() => process.exit(0))
    process.on('SIGTERM', shutdown)
    process.on('SIGINT', shutdown)
  },
  (err) => {
    console.error(err)
    process.exit(1)
  },
)
