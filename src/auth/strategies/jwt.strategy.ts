import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { UsersService } from '../../users/services/users.service';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TokenBlacklist, TokenBlacklistDocument } from '../schemas/token-blacklist.schema';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private usersService: UsersService,
    private configService: ConfigService,
    @InjectModel(TokenBlacklist.name)
    private blacklistModel: Model<TokenBlacklistDocument>,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('JWT_SECRET') || 'secret_key',
      passReqToCallback: true,
    });
  }

  async validate(req: any, payload: any) {
    // Extract raw token from Authorization header
    const token = ExtractJwt.fromAuthHeaderAsBearerToken()(req);

    if (token) {
      const blacklisted = await this.blacklistModel.findOne({ token }).lean();
      if (blacklisted) {
        throw new UnauthorizedException('Token has been invalidated. Please log in again.');
      }
    }

    const user = await this.usersService.findById(payload.sub);
    if (!user) {
      throw new UnauthorizedException();
    }
    return user;
  }
}
