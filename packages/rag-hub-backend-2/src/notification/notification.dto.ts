/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-22 11:00:00
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 14:58:33
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/notification/notification.dto.ts
 */
import { IsArray, IsOptional, IsString, MaxLength, MinLength } from 'class-validator'

export class BroadcastNotificationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title!: string

  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string

  /** 不传或空数组表示发给所有启用用户 */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  userIds?: string[]
}
