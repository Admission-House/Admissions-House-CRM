import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { pageQuerySchema } from '../common/pagination.js';
import type { AuthContext } from '../auth/auth-context.js';
import { DownloadAlerts } from '../notifications/download-alerts.service.js';
import { Background, CurrentAuth, Heavy, RequirePermissions } from '../auth/decorators.js';
import {
  AssignDto,
  BulkAssignDto,
  BulkDeleteDto,
  BulkStatusDto,
  ChangeStatusDto,
  CreateLeadDto,
  ExportLeadsDto,
  FilterValuesDto,
  ListLeadsDto,
  NoteDto,
  HandOutDto,
  TakeBackDto,
  TransferLeadsDto,
  UpdateLeadDto,
} from './leads.dto.js';
import { LeadsService } from './leads.service.js';

class ActivitiesQueryDto extends createZodDto(pageQuerySchema) {}

@ApiTags('leads')
@ApiBearerAuth()
@Controller('leads')
export class LeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly downloads: DownloadAlerts,
  ) {}

  @RequirePermissions('lead.read')
  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: ListLeadsDto) {
    return this.leads.list(auth, query);
  }

  /** Every lead matching the filters, as a CSV or Excel file. */
  @RequirePermissions('lead.export')
  @Heavy()
  @Get('export')
  async export(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ExportLeadsDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const file = await this.leads.exportFile(auth, query);
    await this.downloads.record(
      auth,
      'lead_export',
      `the lead list (${query.format === 'xlsx' ? 'Excel' : 'CSV'})`,
      file.fileName,
    );
    reply
      .header('content-type', file.contentType)
      .header('content-disposition', `attachment; filename="${file.fileName}"`)
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff');
    if (file.nextAfter) reply.header('x-next-after', file.nextAfter);
    return file.body;
  }

  /** The course or region names that can be picked in the list's filters. */
  @RequirePermissions('lead.read')
  @Get('filter-values')
  filterValues(@CurrentAuth() auth: AuthContext, @Query() query: FilterValuesDto) {
    return this.leads.filterValues(auth, query);
  }

  /** Counts for the queue tabs. */
  @RequirePermissions('lead.read')
  @Background()
  @Get('queues')
  queues(@CurrentAuth() auth: AuthContext) {
    return this.leads.queues(auth);
  }

  @RequirePermissions('lead.create')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() body: CreateLeadDto) {
    return this.leads.create(auth, body);
  }

  // Bulk routes come before ":id" so that "bulk" is not read as a lead id.

  @RequirePermissions('lead.delete')
  @Post('bulk/delete')
  @HttpCode(200)
  bulkDelete(@CurrentAuth() auth: AuthContext, @Body() body: BulkDeleteDto) {
    return this.leads.bulkDelete(auth, body);
  }

  @RequirePermissions('lead.assign')
  @Post('bulk/assign')
  @HttpCode(200)
  bulkAssign(@CurrentAuth() auth: AuthContext, @Body() body: BulkAssignDto) {
    return this.leads.bulkAssign(auth, body);
  }

  /** Moves the leads one person holds to others. For Admins and Super Admins who hand out leads. */
  @RequirePermissions('lead.assign')
  @Heavy()
  @Post('transfer')
  @HttpCode(200)
  transfer(@CurrentAuth() auth: AuthContext, @Body() body: TransferLeadsDto) {
    return this.leads.transferAll(auth, body);
  }

  /** What taking back these leads would do (how many, from whom). Changes nothing. */
  @RequirePermissions('lead.dump')
  @Post('take-back/preview')
  @HttpCode(200)
  takeBackPreview(@CurrentAuth() auth: AuthContext, @Body() body: TakeBackDto) {
    return this.leads.takeBackPreview(auth, body);
  }

  /** The lead dump: takes leads back from counsellors into the caller's name. Run again while `remaining` is more than 0. */
  @RequirePermissions('lead.dump')
  @Heavy()
  @Post('take-back')
  @HttpCode(200)
  takeBack(@CurrentAuth() auth: AuthContext, @Body() body: TakeBackDto) {
    return this.leads.takeBack(auth, body);
  }

  /** What the lead dump holds, and what has been taken back and handed out: the Super Admins' panel. */
  @RequirePermissions('lead.dump')
  @Get('dump/summary')
  dumpSummary(@CurrentAuth() auth: AuthContext) {
    return this.leads.dumpSummary(auth);
  }

  /** Who would get how many leads if the dump were handed out now. Changes nothing. */
  @RequirePermissions('lead.dump')
  @Post('hand-out/preview')
  @HttpCode(200)
  handOutPreview(@CurrentAuth() auth: AuthContext, @Body() body: HandOutDto) {
    return this.leads.handOutPreview(auth, body);
  }

  /** Hands the dump's open leads out to the counsellors who are working now, up to `perPerson` each. */
  @RequirePermissions('lead.dump')
  @Heavy()
  @Post('hand-out')
  @HttpCode(200)
  handOut(@CurrentAuth() auth: AuthContext, @Body() body: HandOutDto) {
    return this.leads.handOut(auth, body);
  }

  @RequirePermissions('lead.assign')
  @Post('bulk/status')
  @HttpCode(200)
  bulkStatus(@CurrentAuth() auth: AuthContext, @Body() body: BulkStatusDto) {
    return this.leads.bulkStatus(auth, body);
  }

  @RequirePermissions('lead.read')
  @Get(':id')
  get(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.leads.get(auth, id);
  }

  @RequirePermissions('lead.update')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateLeadDto,
  ) {
    return this.leads.update(auth, id, body);
  }

  @RequirePermissions('lead.update')
  @Post(':id/status')
  @HttpCode(200)
  changeStatus(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ChangeStatusDto,
  ) {
    return this.leads.changeStatus(auth, id, body);
  }

  @RequirePermissions('lead.assign')
  @Post(':id/assign')
  @HttpCode(200)
  assign(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignDto,
  ) {
    return this.leads.assign(auth, id, body);
  }

  @RequirePermissions('lead.update')
  @Post(':id/notes')
  addNote(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: NoteDto,
  ) {
    return this.leads.addNote(auth, id, body.remark);
  }

  @RequirePermissions('lead.read')
  @Get(':id/activities')
  activities(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ActivitiesQueryDto,
  ) {
    return this.leads.activities(auth, id, query);
  }

  @RequirePermissions('lead.delete')
  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.leads.remove(auth, id);
  }

  /** Permanently erases the student's personal data (name, phones, documents, recordings, notes). Cannot be undone. */
  @RequirePermissions('lead.erase')
  @Post(':id/erase')
  @HttpCode(200)
  erase(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.leads.erase(auth, id);
  }
}
