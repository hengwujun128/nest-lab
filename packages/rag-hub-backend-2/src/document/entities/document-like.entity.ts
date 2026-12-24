/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-22 11:00:00
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 14:55:19
 * @Description: 文档点赞实体
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/document/entities/document-like.entity.ts
 */
import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm'
import { bigintTransformer } from '../../common/transformers/bigint.transformer'

@Entity('kh_document_like')
export class DocumentLikeEntity {
  @PrimaryColumn({ type: 'bigint', transformer: bigintTransformer })
  id!: string

  @Column({
    name: 'document_id',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  documentId!: string

  @Column({ name: 'user_id', type: 'bigint', transformer: bigintTransformer })
  userId!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt!: Date
}
