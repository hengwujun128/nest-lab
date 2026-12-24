/*
 * @Author: 张泽全 hengwujun128@gmail.com
 * @Date: 2026-07-23 13:31:18
 * @LastEditors: 张泽全 hengwujun128@gmail.com
 * @LastEditTime: 2026-12-22 15:28:02
 * @Description:
 * @FilePath: /nest-lab/packages/rag-hub-backend-2/src/document/document.controller.ts
 */
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Put,
  Delete,
  Query,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { DocumentService } from './document.service'
import { CreateDocumentDto } from './dto/create-document.dto'
import { UpdateDocumentDto } from './dto/update-document.dto'
import { QueryDocumentDto } from './dto/query-document.dto'
import { UploadParseDto } from './dto/upload-parse.dto'
import { DocumentReviewService } from './document-review.service'
import { QueryReviewTasksDto, ReviewDecisionDto } from './dto/review.dto'

import { CurrentUser } from '../auth/decorators/current-user.decorator'
import type { AuthUser } from '../auth/auth-user.interface'
import { PermissionCode } from '../common/constants/permissions'
import { RequirePermission } from '../auth/decorators/require-permission.decorator'
import { Roles } from 'src/auth/decorators/roles.decorator'
import { RoleCode } from 'src/common/constants/roles'
import { DocumentSocialService } from './document-social.service'

/** 文档接口 */
@Controller('documents')
export class DocumentController {
  constructor(
    private readonly documentService: DocumentService,
    private readonly reviewService: DocumentReviewService,
    private readonly documentSocialService: DocumentSocialService,
  ) {}

  /** 创建文档 */
  @Post()
  @RequirePermission(PermissionCode.documentCreate)
  create(@Body() dto: CreateDocumentDto, @CurrentUser() user: AuthUser) {
    return this.documentService.create(dto, user)
  }

  /** 上传文件并解析为 Markdown，创建草稿（form-data 字段名: file） */
  @Post('upload/parse')
  @RequirePermission(PermissionCode.documentCreate)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 200 * 1024 * 1024 }, // 200MB
    }),
  )
  uploadAndParse(
    @UploadedFile() file: Express.Multer.File,
    @Body() meta: UploadParseDto,
    @CurrentUser() user: AuthUser,
  ) {
    if (!file) {
      throw new BadRequestException('请上传文件（form-data 字段名: file）')
    }
    return this.documentService.uploadAndCreateDocument(file, meta, user)
  }

  /** 审核待办列表（须在 @Get(':id') 之前注册，避免路由被 :id 吃掉） */
  @Get('reviews/tasks')
  @Roles(RoleCode.ADMIN, RoleCode.REVIEWER)
  @RequirePermission(PermissionCode.documentReview)
  listReviewTasks(@Query() query: QueryReviewTasksDto) {
    return this.reviewService.listTasks(query)
  }

  /** 待审核数量（导航角标等） */
  @Get('reviews/tasks/pending-count')
  @Roles(RoleCode.ADMIN, RoleCode.REVIEWER)
  @RequirePermission(PermissionCode.documentReview)
  pendingReviewCount() {
    return this.reviewService.getPendingCount()
  }

  /** 分页查询文档列表（仅元数据） */
  @Get()
  @RequirePermission(PermissionCode.documentList)
  findAll(@Query() query: QueryDocumentDto, @CurrentUser() user: AuthUser) {
    return this.documentService.findAll(query, user)
  }

  /**  直接发布文档（无审核；发布后 MQ 异步触发 RAG / KG / ES） */
  @Put(':id/publish')
  @RequirePermission(PermissionCode.documentEdit)
  publish(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.publish(id, user)
  }

  /** 归档：Published → Archived，并清 RAG/Search/KG 索引 */
  @Put(':id/archive')
  @RequirePermission(PermissionCode.documentEdit)
  archive(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.archive(id, user)
  }

  /** 下架编辑：Published → Draft，清索引后可改内容再提审/发布 */
  @Put(':id/save-draft')
  @RequirePermission(PermissionCode.documentEdit)
  saveAsDraft(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.saveAsDraft(id, user)
  }

  /** 单独提交审核（也可由 publish 在需审核时内部调用） */
  @Post(':id/reviews/submit')
  @RequirePermission(PermissionCode.documentReview)
  submitReview(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.reviewService.submitForReview(id, user)
  }

  /** 当前待审记录（review_result IS NULL） */
  @Get(':id/reviews/current')
  @RequirePermission(PermissionCode.documentList, PermissionCode.documentReview)
  getCurrentReview(@Param('id') id: string) {
    return this.reviewService.getCurrentReview(id)
  }

  /** 该文档全部审核历史，按 created_at 倒序 */
  @Get(':id/reviews/history')
  @RequirePermission(PermissionCode.documentList, PermissionCode.documentReview)
  getReviewHistory(@Param('id') id: string) {
    return this.reviewService.getReviewHistory(id)
  }

  /** 审核通过 → 文档 Published + 重建索引 */
  @Post('reviews/tasks/:taskId/approve')
  @Roles(RoleCode.REVIEWER, RoleCode.ADMIN)
  @RequirePermission(PermissionCode.documentReview)
  approveReview(@Param('taskId') taskId: string, @Body() dto: ReviewDecisionDto, @CurrentUser() user: AuthUser) {
    return this.reviewService.approveReview(taskId, user.userId, user.realName ?? user.username, dto.reviewComment)
  }

  /** 审核驳回 → 文档回 Draft，作者可修改后再次 submit */
  @Post('reviews/tasks/:taskId/reject')
  @Roles(RoleCode.REVIEWER, RoleCode.ADMIN)
  @RequirePermission(PermissionCode.documentReview)
  rejectReview(@Param('taskId') taskId: string, @Body() dto: ReviewDecisionDto, @CurrentUser() user: AuthUser) {
    return this.reviewService.rejectReview(taskId, dto.reviewComment ?? '', user.userId, user.realName ?? user.username)
  }

  /** 查询文档详情（含正文） */
  @Get(':id')
  @RequirePermission(PermissionCode.documentList)
  async findOne(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    // return this.documentService.findOne(id, true, user)
    const doc = await this.documentService.findOne(id, true, user)
    const flags = await this.documentSocialService.flags(id, user.userId)
    return { ...doc, ...flags }
  }

  /** 更新文档 */
  @Patch(':id')
  @RequirePermission(PermissionCode.documentEdit)
  update(@Param('id') id: string, @Body() dto: UpdateDocumentDto, @CurrentUser() user: AuthUser) {
    return this.documentService.update(id, dto, user)
  }

  /** 软删除文档 */
  @Delete(':id')
  @RequirePermission(PermissionCode.documentDelete)
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.documentService.remove(id, user)
  }
}
