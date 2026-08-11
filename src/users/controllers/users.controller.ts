import { Controller, Body, UseGuards, Req, Patch } from '@nestjs/common';
import { UsersService } from '../services/users.service';
import { UpdatePasswordDto } from '../dto/update-password.dto';
import { FcmTokenDto } from '../dto/fcm-token.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { PasswordUpdateGuard } from '../../auth/guards/password-update.guard';

@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard, PasswordUpdateGuard)
export class UsersController {
  constructor(private usersService: UsersService) {}

  @Patch('update-password')
  async updatePassword(
    @Req() req: any,
    @Body() updatePasswordDto: UpdatePasswordDto,
  ) {
    const user = req.user;
    return this.usersService.updatePassword(
      user._id,
      updatePasswordDto.newPassword,
    );
  }

  @Patch('fcm-token')
  async updateFcmToken(@Req() req: any, @Body() dto: FcmTokenDto) {
    return this.usersService.updateFcmToken(req.user._id, dto.token, dto.action);
  }
}
