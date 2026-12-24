/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-22 11:00:00
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 14:54:50
 * @Description: 文档收藏实体
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/document/entities/document-favorite.entity.ts
 */
import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm'
import { bigintTransformer } from '../../common/transformers/bigint.transformer'

@Entity('kh_document_favorite')
export class DocumentFavoriteEntity {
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
