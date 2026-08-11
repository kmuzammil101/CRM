import {
  ArrayNotEmpty,
  IsArray,
  IsBooleanString,
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';

export class QueryNotificationsDto {
  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  /** 'true' → only unread notifications. */
  @IsOptional()
  @IsBooleanString()
  unread?: string;
}

export type BroadcastTarget = 'all' | 'teams';

export class BroadcastNotificationDto {
  @IsNotEmpty()
  @IsString()
  title: string;

  @IsNotEmpty()
  @IsString()
  body: string;

  @IsIn(['all', 'teams'])
  target: BroadcastTarget;

  /** Required when target = 'teams'. */
  @ValidateIf((o) => o.target === 'teams')
  @IsArray()
  @ArrayNotEmpty()
  @IsMongoId({ each: true })
  teamIds?: string[];

  /** Optional deep-link payload sent with the push + stored on the feed. */
  @IsOptional()
  @IsObject()
  data?: Record<string, string>;
}

/** Body for POST /notifications/team/:teamId — push + feed to all members + lead. */
export class SendTeamNotificationDto {
  @IsNotEmpty()
  @IsString()
  title: string;

  @IsNotEmpty()
  @IsString()
  body: string;

  /** Optional deep-link payload sent with the push + stored on the feed. */
  @IsOptional()
  @IsObject()
  data?: Record<string, string>;
}
