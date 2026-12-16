/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-07-23 13:31:18
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-15 15:39:44
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/main.ts
 */
import { NestFactory } from '@nestjs/core'
import { AppModule } from './app.module'
import { ValidationPipe } from '@nestjs/common'
import { GlobalExceptionFilter } from './common/filters/global-exception.filter'
// import { startLangfuse } from './observability/langfuse'
import { startLangfuseTracing, shutdownLangfuseTracing } from './observability/langfuse'

async function bootstrap() {
  startLangfuseTracing()
  const app = await NestFactory.create(AppModule)

  app.enableCors({
    origin: true,
    credentials: true,
  })

  // 全局管道
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }))

  // 全局过滤器
  app.useGlobalFilters(new GlobalExceptionFilter())

  // 关闭钩子
  app.enableShutdownHooks()

  // 这里是在进程自然退出前，把 Langfuse 还没发出去的 trace 刷掉。process.once 表示这个回调只执行一次。
  process.once('beforeExit', () => {
    shutdownLangfuseTracing()
  })
  await app.listen(process.env.PORT ?? 3000)
}
bootstrap()
