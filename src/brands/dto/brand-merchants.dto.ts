import { ArrayUnique, IsArray, IsEnum } from 'class-validator';
import { PaymentProvider } from '../../common/enums/payment-provider.enum';

/**
 * Sets the merchants a brand may use. An empty array = configured with none
 * enabled (blocks invoice creation for the brand until at least one is added).
 * Omit the whole config (never call this) to leave the brand "allow all".
 */
export class SetBrandMerchantsDto {
  @IsArray()
  @ArrayUnique()
  @IsEnum(PaymentProvider, {
    each: true,
    message: `each merchant must be one of: ${Object.values(PaymentProvider).join(', ')}`,
  })
  enabledMerchants: PaymentProvider[];
}
