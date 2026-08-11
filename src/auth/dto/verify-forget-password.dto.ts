import { IsEmail, IsNotEmpty, IsString, Length } from 'class-validator';

export class VerifyForgetPasswordDto {
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsString()
  @IsNotEmpty()
  @Length(4, 4)
  otp: string;
}
