import { IsEmail, IsNotEmpty, MinLength, IsString } from 'class-validator';

export class SignupAdminDto {
  @IsNotEmpty()
  @IsString()
  name: string;

  @IsEmail()
  email: string;

  @IsNotEmpty()
  @MinLength(6)
  password: string;
}
