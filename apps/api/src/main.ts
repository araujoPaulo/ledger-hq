import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { Logger } from 'nestjs-pino'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'
import { AppModule } from './app.module.js'
import { AppErrorFilter } from './common/app-error.filter.js'
import { notFoundFallback } from './common/not-found-fallback.js'

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true })

  app.useLogger(app.get(Logger))
  app.setGlobalPrefix('api/v1')
  app.use(cookieParser())
  // HSTS covers every port of a hostname, so it would break the plain-HTTP
  // services that share this server's name. A max-age of 0, unlike leaving the
  // header out, also clears the policy from browsers that already stored it.
  app.use(helmet({ strictTransportSecurity: { maxAge: 0 } }))
  app.useGlobalFilters(new AppErrorFilter())

  await app.init()
  app.getHttpAdapter().getInstance().use(notFoundFallback)

  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0')
}

void bootstrap()
