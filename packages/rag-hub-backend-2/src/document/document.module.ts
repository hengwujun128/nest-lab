/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-07-22 15:50:19
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 15:31:54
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

import { NotificationModule } from '../notification/notification.module'
import { CategoryService } from './category.service'
import { CategoryController } from './category.controller'
import { DocumentSocialService } from './document-social.service'
import { DocumentShareService } from './document-share.service'
import { DocumentVersionService } from './document-version.service'
import { ShareController } from './share.controller'
import { DocumentEngagementController, FavoriteController } from './document-engagement.controller'

@Module({
  imports: [
    MongooseModule.forFeature([{ name: DocumentContent.name, schema: DocumentContentSchema }]),
    PipelineModule,
    NotificationModule,
  ],
  controllers: [
    DocumentController,
    CategoryController,
    ShareController,
    DocumentEngagementController,
    FavoriteController,
  ],
  providers: [
    DocumentService,
    FileParserService,
    DocumentReviewService,
    MineruParser,
    CategoryService,
    DocumentSocialService,
    DocumentShareService,
    DocumentVersionService,
  ],
  exports: [DocumentService, FileParserService, DocumentReviewService, MineruParser],
})
export class DocumentModule {}
