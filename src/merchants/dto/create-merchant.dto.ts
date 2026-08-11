import { IsString, IsNotEmpty, IsBoolean, IsOptional } from 'class-validator';

export class CreateMerchantDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsBoolean()
  @IsOptional()
  isEnable?: boolean;
}
