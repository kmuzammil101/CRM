import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

@Injectable()
export class MailService {
  private transporter;
  private readonly logger = new Logger(MailService.name);

  constructor(private configService: ConfigService) {
    this.transporter = nodemailer.createTransport({
      host: this.configService.get<string>('SMTP_HOST'),
      port: this.configService.get<number>('SMTP_PORT'),
      secure: this.configService.get<string>('SMTP_SECURE') === 'true',
      auth: {
        user: this.configService.get<string>('SMTP_USER'),
        pass: this.configService.get<string>('SMTP_PASS'),
      },
    });
  }

  async sendPasswordResetOtp(email: string, otp: string) {
    try {
      // Build OTP digit tiles
      const otpDigitTiles = `
        <table cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto;">
          <tr>
            ${otp
              .split('')
              .map(
                (d) => `
              <td width="56" height="68" align="center" valign="middle" style="
                width:56px; height:68px;
                background:rgba(255,255,255,0.06);
                border:1.5px solid rgba(99,102,241,0.45);
                border-radius:12px;
                font-size:30px;
                font-weight:800;
                color:#ffffff;
                box-shadow:inset 0 1px 0 rgba(255,255,255,0.1), 0 4px 16px rgba(0,0,0,0.35);
              ">
                ${d}
              </td>
              <td width="8"></td>
            `,
              )
              .join('')}
          </tr>
        </table>
      `;

      const htmlTemplate = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8"/>
      <meta name="viewport" content="width=device-width,initial-scale=1.0"/>
      <title>Password Reset</title>
    </head>
    <body style="margin:0;padding:0;background-color:#0d0d1a;font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;">

      <!-- Outer wrapper -->
      <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0d0d1a;padding:40px 16px;">
        <tr>
          <td align="center">

            <!-- Brand row -->
            <table width="520" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
              <tr>
                <td align="center" style="padding-bottom:20px;">
                  <table cellpadding="0" cellspacing="0" border="0">
                    <tr>
                      <td style="
                        width:36px;height:36px;
                        background:linear-gradient(135deg,#6366f1,#8b5cf6);
                        border-radius:10px;
                        text-align:center;
                        vertical-align:middle;
                        font-size:18px;
                        line-height:36px;
                      ">🔗</td>
                      <td style="padding-left:10px;font-size:17px;font-weight:700;color:#ffffff;letter-spacing:-0.3px;">Project Link</td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>

            <!-- Card -->
            <table width="520" cellpadding="0" cellspacing="0" border="0" style="
              max-width:520px;
              background-color:#16162a;
              border-radius:20px;
              border:1px solid rgba(255,255,255,0.07);
              overflow:hidden;
              box-shadow:0 32px 80px rgba(0,0,0,0.6);
            ">

              <!-- Hero banner -->
              <tr>
                <td style="
                  background:linear-gradient(135deg,#1e1b4b 0%,#312e81 50%,#4c1d95 100%);
                  padding:48px 40px 44px;
                  text-align:center;
                ">
                  <!-- Shield circle -->
                  <div style="
                    width:72px;height:72px;
                    background:linear-gradient(135deg,#6366f1,#8b5cf6);
                    border-radius:50%;
                    display:inline-flex;
                    align-items:center;
                    justify-content:center;
                    font-size:32px;
                    margin-bottom:20px;
                    box-shadow:0 8px 32px rgba(99,102,241,0.55);
                    line-height:72px;
                    width:72px;
                  ">🔐</div>
                  <div style="font-size:26px;font-weight:800;color:#ffffff;letter-spacing:-0.5px;margin-bottom:8px;">Reset Your Password</div>
                  <div style="font-size:14px;color:rgba(255,255,255,0.55);">One-time verification code</div>
                </td>
              </tr>

              <!-- Body -->
              <tr>
                <td style="padding:40px 40px 0 40px;">

                  <!-- Greeting -->
                  <p style="font-size:15px;color:#94a3b8;line-height:1.75;margin:0 0 28px 0;">
                    Hello,<br/><br/>
                    We received a request to reset your password on <strong style="color:#e2e8f0;">Project Link</strong>.
                    Use the verification code below to continue. Do not share this code with anyone.
                  </p>

                  <!-- OTP label -->
                  <p style="
                    font-size:11px;font-weight:700;
                    letter-spacing:2.5px;text-transform:uppercase;
                    color:#6366f1;text-align:center;margin:0 0 14px 0;
                  ">Your Verification Code</p>

                  <!-- OTP block -->
                  <div style="
                    background:linear-gradient(135deg,rgba(99,102,241,0.08),rgba(139,92,246,0.08));
                    border:1px solid rgba(99,102,241,0.3);
                    border-radius:16px;
                    padding:28px 20px 20px;
                    text-align:center;
                    margin-bottom:28px;
                  ">
                    <!-- digit tiles rendered via inline-block table trick -->
                    <div style="font-size:0;line-height:0;">
                      ${otpDigitTiles}
                    </div>
                    <p style="margin:18px 0 0 0;font-size:13px;color:#64748b;">
                      Expires in <span style="color:#f59e0b;font-weight:700;">10 minutes</span>
                    </p>
                  </div>

                  <!-- Divider -->
                  <hr style="border:none;border-top:1px solid rgba(255,255,255,0.06);margin:0 0 24px 0;"/>

                  <!-- Warning box -->
                  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="
                    background:rgba(245,158,11,0.07);
                    border:1px solid rgba(245,158,11,0.22);
                    border-radius:12px;
                    margin-bottom:36px;
                  ">
                    <tr>
                      <td style="padding:16px 18px;vertical-align:top;width:28px;font-size:20px;">⚠️</td>
                      <td style="padding:16px 18px 16px 0;vertical-align:top;">
                        <p style="margin:0 0 4px 0;font-size:13px;font-weight:700;color:#fbbf24;">Didn't request this?</p>
                        <p style="margin:0;font-size:13px;color:#94a3b8;line-height:1.6;">
                          If you didn't initiate a password reset, please ignore this email.
                          Your account is safe — no changes have been made.
                        </p>
                      </td>
                    </tr>
                  </table>

                </td>
              </tr>

              <!-- Footer -->
              <tr>
                <td style="
                  background:rgba(0,0,0,0.25);
                  border-top:1px solid rgba(255,255,255,0.05);
                  padding:22px 40px;
                  text-align:center;
                ">
                  <p style="margin:0;font-size:12px;color:#475569;line-height:1.8;">
                    &copy; ${new Date().getFullYear()} Project Link. All rights reserved.<br/>
                    This is an automated message — please do not reply.
                  </p>
                </td>
              </tr>

            </table>
            <!-- /Card -->

          </td>
        </tr>
      </table>

    </body>
    </html>
    `;

      const mailOptions = {
        from: this.configService.get<string>('SMTP_FROM'),
        to: email,
        subject: '🔐 Your Password Reset Code — Project Link',
        text: `Your OTP for password reset is: ${otp}. It will expire in 10 minutes.`,
        html: htmlTemplate,
      };

      await this.transporter.sendMail(mailOptions);
      this.logger.log(`OTP email sent to ${email}`);
    } catch (error) {
      this.logger.error(`Failed to send email to ${email}`, error);
    }
  }
}
