import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UsersService } from '../../users/services/users.service';
import { UserRole } from '../../users/schemas/user.schema';
import { NotificationsService } from '../../notifications/notifications.service';
import { TokenBlacklist, TokenBlacklistDocument } from '../schemas/token-blacklist.schema';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { MailService } from './mail.service';

@Injectable()
export class AuthService {
  constructor(
    private usersService: UsersService,
    private jwtService: JwtService,
    private mailService: MailService,
    private notificationsService: NotificationsService,
    @InjectModel(TokenBlacklist.name)
    private blacklistModel: Model<TokenBlacklistDocument>,
  ) {}

  async validateUser(email: string, pass: string): Promise<any> {
    // includeDeleted=true so we can detect deleted accounts specifically
    const user = await this.usersService.findByEmail(email, true);
    if (!user) return null;

    // Deleted account — show explicit message rather than generic invalid credentials
    if (user.isDeleted) {
      throw new BadRequestException('your account has been deleted by admin');
    }

    if (await bcrypt.compare(pass, user.password)) {
      const { password, ...result } = user.toObject();
      return result;
    }
    return null;
  }

  async login(user: any) {
    const payload = { email: user.email, sub: user._id, role: user.role };
    void this.notificationsService.notifyWelcomeLogin(user._id.toString(), user.name);
    return {
      access_token: this.jwtService.sign(payload),
      user: {
        id: user._id,
        email: user.email,
        role: user.role,
        name: user.name,
        job: user.job,
        position: user.position,
        isPasswordUpdateRequired: user.isPasswordUpdateRequired,
      },
    };
  }

  async signupAdmin(name: string, email: string, pass: string) {
    return this.usersService.create(
      name,
      email,
      pass,
      UserRole.ADMIN,
      undefined,
      false,
    ); // Admin doesn't need to change password by default
  }

  async forgetPassword(email: string) {
    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Generate 4 digit OTP
    const otp = crypto.randomInt(1000, 10000).toString();
    // const otp = '1234';
    const expires = new Date();
    expires.setMinutes(expires.getMinutes() + 10);

    await this.usersService.updateUser(user._id.toString(), {
      resetPasswordOtp: otp,
      resetPasswordOtpExpires: expires,
    } as any);

    await this.mailService.sendPasswordResetOtp(email, otp);

    return { message: 'OTP sent to your email' };
  }

  async verifyForgetPassword(email: string, otp: string) {
    const user = await this.usersService.findByEmail(email);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!user.resetPasswordOtp || user.resetPasswordOtp !== otp) {
      throw new BadRequestException('Invalid OTP');
    }

    if (
      user.resetPasswordOtpExpires &&
      new Date() > user.resetPasswordOtpExpires
    ) {
      throw new BadRequestException('OTP has expired');
    }

    // Clear OTP
    await this.usersService.updateUser(user._id.toString(), {
      resetPasswordOtp: null,
      resetPasswordOtpExpires: null,
    } as any);

    // Generate access token
    const payload = { email: user.email, sub: user._id, role: user.role };
    return {
      access_token: this.jwtService.sign(payload),
      message: 'OTP verified successfully',
    };
  }

  async resetPassword(userId: string, newPassword: string) {
    await this.usersService.updatePassword(userId, newPassword);
    return { message: 'Password reset successfully' };
  }

  async logout(token: string, userId: string, fcmToken?: string): Promise<void> {
    // Decode to get the expiry — use it as the blacklist TTL
    const decoded: any = this.jwtService.decode(token);
    const expiresAt = decoded?.exp
      ? new Date(decoded.exp * 1000)
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // fallback: 30d

    await this.blacklistModel.updateOne(
      { token },
      { token, expiresAt },
      { upsert: true },
    );

    // Remove FCM token for this browser session if provided
    if (fcmToken) {
      await this.usersService.updateFcmToken(userId, fcmToken, 'unregister');
    }
  }
}
