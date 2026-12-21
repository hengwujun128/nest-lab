/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-07-22 15:50:19
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-18 15:43:16
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/document/document.module.ts
 */
import { Module } from '@nestjs/common'
import { MongooseModule } from '@nestjs/mongoose'
import { DocumentService } from './document.service'
import { DocumentController } from './document.controller'
import { DocumentContent, DocumentContentSchema } from './schemas/document-content.schema'
import { FileParserService } from './parser/file-parser.service'
import { MineruParser } from './parser/mineru.parser'
import { PipelineModule } from '../pipeline/pipeline.module'

import { DocumentReviewService } from './document-review.service'

@Module({
  imports: [MongooseModule.forFeature([{ name: DocumentContent.name, schema: DocumentContentSchema }]), PipelineModule],
  controllers: [DocumentController],
  providers: [DocumentService, FileParserService, DocumentReviewService, MineruParser],
  exports: [DocumentService, FileParserService, DocumentReviewService, MineruParser],
})
export class DocumentModule {}
