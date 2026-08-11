import {
  Controller,
  Post,
  Body,
  UnauthorizedException,
  UseGuards,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';

class LogoutDto {
  @IsOptional()
  @IsString()
  fcmToken?: string;
}
import { AuthService } from '../services/auth.service';
import { LoginDto } from '../dto/login.dto';
import { SignupAdminDto } from '../dto/signup-admin.dto';
import { ForgetPasswordDto } from '../dto/forget-password.dto';
import { VerifyForgetPasswordDto } from '../dto/verify-forget-password.dto';
import { ResetPasswordDto } from '../dto/reset-password.dto';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { Roles } from '../decorators/roles.decorator';
import { UserRole } from '../../users/schemas/user.schema';
import { ThrottleGuard } from '../../common/throttle/throttle.guard';
import { Throttle } from '../../common/throttle/throttle.decorator';

@Controller('auth')
// Rate-limits only the routes that carry @Throttle below (credential/OTP
// endpoints); every other route on this controller is unaffected.
//adding comment to push
@UseGuards(ThrottleGuard)
export class AuthController {
  constructor(private authService: AuthService) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @Post('signup/admin')
  async signupAdmin(@Body() signupAdminDto: SignupAdminDto) {
    return this.authService.signupAdmin(
      signupAdminDto.name,
      signupAdminDto.email,
      signupAdminDto.password,
    );
  }

  // Brute-force protection: 10 login attempts / minute PER ACCOUNT (by email),
  // not per IP — so an office full of users sharing one public IP isn't
  // collectively locked out, while each account is still protected.
  @Throttle({ limit: 10, windowMs: 60_000, by: 'email' })
  @Post('login')
  async login(@Body() loginDto: LoginDto) {
    const user = await this.authService.validateUser(
      loginDto.email,
      loginDto.password,
    );
    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }
    return this.authService.login(user);
  }

  // OTP send: 5 / minute PER ACCOUNT (by email) — throttles inbox spam without
  // penalizing other users on the same office IP.
  @Throttle({ limit: 5, windowMs: 60_000, by: 'email' })
  @Post('forget-password')
  async forgetPassword(@Body() forgetPasswordDto: ForgetPasswordDto) {
    return this.authService.forgetPassword(forgetPasswordDto.email);
  }

  // OTP verify: 10 / minute PER ACCOUNT (by email) — blocks brute-forcing the
  // OTP code for a given account, IP-independent.
  @Throttle({ limit: 10, windowMs: 60_000, by: 'email' })
  @Post('verify-forget-password')
  async verifyForgetPassword(
    @Body() verifyForgetPasswordDto: VerifyForgetPasswordDto,
  ) {
    return this.authService.verifyForgetPassword(
      verifyForgetPasswordDto.email,
      verifyForgetPasswordDto.otp,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('reset-password')
  async resetPassword(@Req() req, @Body() resetPasswordDto: ResetPasswordDto) {
    return this.authService.resetPassword(
      req.user._id.toString(),
      resetPasswordDto.newPassword,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req, @Body() dto: LogoutDto) {
    const token = req.headers.authorization?.replace('Bearer ', '');
    await this.authService.logout(token, req.user._id.toString(), dto.fcmToken);
    return { message: 'Logged out successfully' };
  }
}
