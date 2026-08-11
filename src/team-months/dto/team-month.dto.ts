import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

const MONTH_LABEL_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

export class UserTargetDto {
  @IsMongoId()
  userId: string;

  @IsNumber()
  @Min(0)
  amount: number;
}

export class OpenTeamMonthDto {
  /** e.g. "2026-05" — defaults to the month of startDate */
  @IsOptional()
  @IsString()
  @Matches(MONTH_LABEL_REGEX, { message: 'label must be in YYYY-MM format' })
  label?: string;

  /** Defaults to today */
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsNumber()
  @Min(0)
  teamTarget: number;

  /** Defaults to each member's current User.target.amount */
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => UserTargetDto)
  userTargets?: UserTargetDto[];
}

export class CloseTeamMonthDto {
  /**
   * The day the month closes (inclusive — the whole day counts in the closed
   * month). Defaults to today. The next period starts the following day.
   */
  @IsOptional()
  @IsDateString()
  closeDate?: string;

  /** Auto-open the next period after closing. Defaults to true. */
  @IsOptional()
  @IsBoolean()
  openNext?: boolean;

  /** Team target for the next period — defaults to the closed period's target */
  @IsOptional()
  @IsNumber()
  @Min(0)
  nextTeamTarget?: number;

  /** Per-user targets for the next period — defaults to the closed period's */
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => UserTargetDto)
  nextUserTargets?: UserTargetDto[];
}

export class QueryTeamMonthsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  limit?: number;
}

export class TeamMonthReportQueryDto {
  @IsString()
  @Matches(MONTH_LABEL_REGEX, { message: 'label must be in YYYY-MM format' })
  label: string;
}

/**
 * Query for the all-teams month revenue total. month + year identify the
 * "YYYY-MM" label; each team's revenue is taken over its own custom window.
 */
export class MonthRevenueQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month: number;

  @Type(() => Number)
  @IsInt()
  @Min(2000)
  year: number;
}

export class MyMonthQueryDto {
  /** View a specific month — defaults to the currently open one */
  @IsOptional()
  @IsString()
  @Matches(MONTH_LABEL_REGEX, { message: 'label must be in YYYY-MM format' })
  label?: string;
}

export class MyMonthInvoicesQueryDto {
  /** View a specific month — defaults to the currently open one */
  @IsOptional()
  @IsString()
  @Matches(MONTH_LABEL_REGEX, { message: 'label must be in YYYY-MM format' })
  label?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  limit?: number;
}

export class UserPerformanceQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  year?: number;
}
