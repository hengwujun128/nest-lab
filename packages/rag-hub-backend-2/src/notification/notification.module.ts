/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-22 11:00:00
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 14:59:17
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/notification/notification.module.ts
 */
import { Module } from '@nestjs/common'
import { NotificationController } from './notification.controller'
import { NotificationService } from './notification.service'

@Module({
  controllers: [NotificationController],
  providers: [NotificationService],
  exports: [NotificationService],
})
export class NotificationModule {}
