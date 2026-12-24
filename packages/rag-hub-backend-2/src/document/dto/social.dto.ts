/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-22 11:00:00
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 14:57:03
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/document/dto/social.dto.ts
 */
import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator'

import { Type } from 'class-transformer'

export class CreateCommentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string

  /** 回复哪条评论；只能回复顶层评论 */
  @IsOptional()
  @IsString()
  parentId?: string
}

export class CreateShareDto {
  /** 不传则链接无需密码 */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  password?: string

  /** 不传则长期有效，最长 365 天 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  expireDays?: number
}

export class AccessShareDto {
  @IsOptional()
  @IsString()
  @MaxLength(32)
  password?: string
}
