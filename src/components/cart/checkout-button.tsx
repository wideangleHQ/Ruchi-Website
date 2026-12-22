"use client";

import React, { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { redirectToCheckoutAction } from "@/lib/shopify/cart-actions";

function SubmitButton({ disabled }: { disabled?: boolean }) {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending || disabled}
      className="w-full h-12 sm:h-12.5 rounded-xl bg-[#168a4a] hover:bg-[#0e6337] active:scale-[0.99] text-white font-bold text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center transition-all shadow-md hover:shadow-lg disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
      aria-label="Proceed to Checkout"
    >
      {pending ? (
        <span>Redirecting to Checkout…</span>
      ) : (
        <span>Proceed to Checkout</span>
      )}
    </button>
  );
}

export function CheckoutButton({ disabled }: { disabled?: boolean }) {
  const [state, formAction] = useActionState(redirectToCheckoutAction, undefined);

  return (
    <form action={formAction}>
      <SubmitButton disabled={disabled} />
      {state?.error && (
        <p role="alert" className="mt-2 text-xs font-medium text-[#c62828] text-center">
          {state.error}
        </p>
      )}
    </form>
  );
}
