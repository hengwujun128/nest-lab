/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-07-22 15:50:19
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-07-23 10:45:13
 * @Description:
 * @FilePath: /rag-hub-backend/src/document/dto/update-document.dto.ts
 */
import { PartialType, OmitType } from '@nestjs/mapped-types'
import { IsInt, IsOptional, IsString, Min, ValidateIf } from 'class-validator'
import { CreateDocumentDto } from './create-document.dto'

/** 更新文档（字段均可选） */
export class UpdateDocumentDto extends PartialType(OmitType(CreateDocumentDto, ['createBy'] as const)) {
  /** 保存正文时必须提交打开编辑器时的版本 */
  @ValidateIf((dto: UpdateDocumentDto) => dto.content !== undefined || dto.version !== undefined)
  @IsInt()
  @Min(1)
  version?: number

  /** 更新人 ID */
  @IsOptional()
  @IsString()
  updateBy?: string
}

/** 恢复操作基于当前正文版本，目标历史版本由路径指定。 */
export class RestoreDocumentDto {
  @IsInt()
  @Min(1)
  version!: number
}
