import { IsIn, IsNotEmpty, IsString } from 'class-validator';

export class FcmTokenDto {
  @IsString()
  @IsNotEmpty()
  token: string;

  @IsIn(['register', 'unregister'])
  action: 'register' | 'unregister';
}
