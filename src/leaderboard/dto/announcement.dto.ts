import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { AnnouncementBoard } from '../schemas/announcement.schema';

export class CreateAnnouncementDto {
  @IsNotEmpty()
  @IsString()
  title: string;

  @IsNotEmpty()
  @IsString()
  message: string;

  /** Which board(s) receive this announcement in real time. */
  @IsIn(['frontsell', 'upsell', 'both'])
  target: AnnouncementBoard;
}

export class QueryAnnouncementsDto {
  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  /** Optional board filter for the history list. */
  @IsOptional()
  @IsIn(['frontsell', 'upsell', 'both'])
  board?: AnnouncementBoard;
}
