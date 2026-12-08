import { Injectable, OnApplicationShutdown } from '@nestjs/common'
import { shutdownLangfuse } from './langfuse'

/** 进程退出前把还在队列里的 span 发出去。 */
@Injectable()
export class LangfuseLifecycle implements OnApplicationShutdown {
  onApplicationShutdown() {
    return shutdownLangfuse()
  }
}
