import {
  IsNotEmpty,
  IsString,
  IsNumber,
  IsMongoId,
  IsDateString,
  IsOptional,
  IsArray,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class UserTeamTargetDto {
  @IsNotEmpty()
  @IsMongoId()
  userId: string;

  @IsNotEmpty()
  @IsNumber()
  amount: number;

  @IsNotEmpty()
  @IsDateString()
  fromDate: Date;

  @IsNotEmpty()
  @IsDateString()
  toDate: Date;
}

export class CreateTeamDto {
  @IsNotEmpty()
  @IsString()
  teamName: string;

  @IsNotEmpty()
  @IsMongoId()
  assignTeamLead: string;

  @IsNotEmpty()
  @IsNumber()
  target: number;

  @IsNotEmpty()
  @IsDateString()
  startDate: Date;

  @IsNotEmpty()
  @IsDateString()
  endDate: Date;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UserTeamTargetDto)
  users?: UserTeamTargetDto[];

  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  brands?: string[];
}

export class UpdateTeamDto {
  @IsOptional() @IsString() teamName?: string;
  @IsOptional() @IsMongoId() assignTeamLead?: string;
  @IsOptional() @IsNumber() target?: number;
  @IsOptional() @IsDateString() startDate?: Date;
  @IsOptional() @IsDateString() endDate?: Date;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UserTeamTargetDto)
  users?: UserTeamTargetDto[];

  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  brands?: string[];
}

export class AddTeamMemberDto {
  @IsNotEmpty()
  @IsMongoId()
  userId: string;

  @IsNotEmpty()
  @IsNumber()
  amount: number;

  @IsNotEmpty()
  @IsDateString()
  fromDate: Date;

  @IsNotEmpty()
  @IsDateString()
  toDate: Date;
}
