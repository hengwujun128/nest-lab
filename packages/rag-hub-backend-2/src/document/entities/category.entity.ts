/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-12-22 11:00:00
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 14:15:57
 * @Description: 文档分类（树，parent_id=0 为根）
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/document/entities/category.entity.ts
 */
import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm'
import { bigintTransformer } from '../../common/transformers/bigint.transformer'

/** 文档分类（树，parent_id=0 为根） */
@Entity('kh_category')
export class CategoryEntity {
  @PrimaryColumn({ type: 'bigint', transformer: bigintTransformer })
  id!: string

  @Column({ type: 'varchar', length: 100 })
  name!: string

  @Column({
    name: 'parent_id',
    type: 'bigint',
    default: 0,
    transformer: bigintTransformer,
  })
  parentId!: string

  @Column({ type: 'int', default: 0 })
  sort!: number

  @Column({ type: 'varchar', length: 500, nullable: true })
  description?: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt!: Date

  @Column({ type: 'boolean', default: false })
  deleted!: boolean
}
