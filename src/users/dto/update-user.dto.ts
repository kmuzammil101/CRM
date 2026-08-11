import {
  IsEmail,
  MinLength,
  IsEnum,
  IsOptional,
  IsNumber,
  IsMongoId,
  IsString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { TargetDto } from './create-user.dto';
import { UserRole, JobRole, Position } from '../schemas/user.schema';

export class UpdateUserDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @MinLength(6)
  password?: string;

  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @IsOptional()
  @IsEnum(JobRole)
  job?: JobRole;

  @IsOptional()
  @IsEnum(Position)
  position?: Position;

  @IsOptional()
  @ValidateNested()
  @Type(() => TargetDto)
  target?: TargetDto;
}
