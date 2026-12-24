/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-22 11:00:00
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 11:18:15
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/document/entities/document-version.entity.ts
 */
import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm'
import { bigintTransformer } from '../../common/transformers/bigint.transformer'

/** 正文每次保存一条。回滚会再写一条新版本，不覆盖历史。 */
@Entity('kh_document_version')
export class DocumentVersionEntity {
  @PrimaryColumn({ type: 'bigint', transformer: bigintTransformer })
  id!: string

  @Column({
    name: 'document_id',
    type: 'bigint',
    transformer: bigintTransformer,
  })
  documentId!: string

  @Column({ type: 'int' })
  version!: number

  @Column({ type: 'varchar' })
  title!: string

  @Column({ type: 'text' })
  content!: string

  @Column({ type: 'varchar', nullable: true })
  summary?: string | null

  @Column({
    name: 'created_by',
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  createBy!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt!: Date
}
