"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { useCartDrawer } from "@/context/cart-context";

export function CheckoutButton({ disabled }: { disabled?: boolean }) {
  const router = useRouter();
  const { closeCart } = useCartDrawer();

  const handleProceed = () => {
    if (disabled) return;
    closeCart();
    router.push("/checkout");
  };

  return (
    <button
      type="button"
      onClick={handleProceed}
      disabled={disabled}
      className="w-full h-12 sm:h-12.5 rounded-xl bg-[#168a4a] hover:bg-[#0e6337] active:scale-[0.99] text-white font-bold text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center transition-all shadow-md hover:shadow-lg disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
      aria-label="Proceed to Checkout"
    >
      <span>Proceed to Checkout</span>
    </button>
  );
}
