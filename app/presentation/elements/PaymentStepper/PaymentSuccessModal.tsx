import { useEffect, useRef } from "react";
import { PopUpModal } from "~/presentation/elements/PopUpModal";
import type { CartItem } from "./StepperBL";
import { formatDollars } from "~/data/Objects";
import {
  logPaymentActivity,
  PAYMENT_ACTION,
  type ActivityContext,
} from "~/data/Analytics";

export interface PaymentSuccessModalProps {
  active: boolean;
  email: string;
  cart: CartItem[];
  inShrink: boolean;
  title?: string;
  body?: string;
  ctaLabel?: string;
  ctaHref?: string;
  onCta?: () => void;
  onClose: () => void;
  /** Session + brand for the `payment.success` analytics row. Optional. */
  context?: ActivityContext;
}

/******************************
 * PaymentSuccessModal component
 * Shown after a successful Stripe checkout, displaying a thank-you message,
 * the recipient email, and the total amount paid. Pass `title`, `body`,
 * `ctaLabel`, and `onCta` to customize the copy and post-success action.
 */
export function PaymentSuccessModal({
  active,
  email,
  cart,
  inShrink,
  title = "Thank you for your payment!",
  body,
  ctaLabel,
  onCta,
  onClose,
  context = null,
}: PaymentSuccessModalProps) {
  const totalCents = cart.reduce(
    (sum, item) =>
      sum + item.product.amount * item.quantity,
    0,
  );
  const total = totalCents / 100;
  const logged = useRef(false);

  // Log the funnel's last step once per showing.
  useEffect(() => {
    if (!active) {
      logged.current = false;
      return;
    }
    if (logged.current) return;
    logged.current = true;
    logPaymentActivity(
      PAYMENT_ACTION.PAYMENT_SUCCESS,
      context,
      {
        amount_cents: totalCents,
      },
    );
  }, [active, context, totalCents]);

  return (
    <PopUpModal
      active={active}
      onClose={onClose}
      width={inShrink ? "90vw" : 420}
      icon={{
        name: "checkmark-circle",
        color: "var(--accent)",
        size: 60,
      }}
    >
      <h3 className="center mt-10">{title}</h3>

      <p
        style={{ textAlign: "center" }}
        className="mt-10"
      >
        A receipt has been sent to{" "}
        <strong>{email}</strong>
      </p>

      {body && (
        <p
          style={{ textAlign: "center" }}
          className="mt-10"
        >
          {body}
        </p>
      )}

      <div className="row between mt-10 accent p-10 boxed">
        <p>
          <strong>Total</strong>
        </p>
        <p>
          <strong>${formatDollars(total)}</strong>
        </p>
      </div>

      {ctaLabel && (
        <button
          role="button"
          onClick={() => {
            onCta?.();
            onClose();
          }}
          className="w-100 center middle row p-10 outline-secondary mt-10"
        >
          {ctaLabel}
        </button>
      )}
    </PopUpModal>
  );
}
