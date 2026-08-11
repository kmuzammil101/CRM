import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class PackageItemDto {
  @IsNotEmpty()
  @IsString()
  name: string;

  /** Rich-text HTML; optional. */
  @IsOptional()
  @IsString()
  description?: string;

  @IsNumber()
  @Min(0)
  rate: number;
}

export class CreatePackageDto {
  @IsNotEmpty()
  @IsString()
  packageName: string;

  @IsMongoId()
  categoryId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PackageItemDto)
  items: PackageItemDto[];
}

export class UpdatePackageDto {
  @IsOptional()
  @IsNotEmpty()
  @IsString()
  packageName?: string;

  @IsOptional()
  @IsMongoId()
  categoryId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PackageItemDto)
  items?: PackageItemDto[];
}

export class QueryPackagesDto {
  @IsOptional()
  @IsString()
  page?: string;

  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsMongoId()
  categoryId?: string;

  @IsOptional()
  @IsString()
  search?: string;
}
