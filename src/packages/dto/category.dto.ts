import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateCategoryDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(60)
  name: string;
}

export class UpdateCategoryDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(60)
  name: string;
}

export class QueryCategoriesDto {
  @IsOptional()
  @IsString()
  search?: string;
}
