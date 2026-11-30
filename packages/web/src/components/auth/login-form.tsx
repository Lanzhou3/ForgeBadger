"use client";

import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { safeRedirectTarget } from "@/lib/auth-navigation";
import { useAuth } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";
import { gatewayBaseUrl, getAuthBootstrapStatus, isGatewayUnreachable } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface FormData {
  email: string;
  password: string;
}

export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login, localLogin } = useAuth();
  const { t } = useLanguage();
  const [isHydrated, setIsHydrated] = useState(false);
  const [localModeAvailable, setLocalModeAvailable] = useState(false);
  const [localSigningIn, setLocalSigningIn] = useState(false);
  const schema = useMemo(() => z.object({
    email: z.string().email(t("auth.emailInvalid")),
    password: z.string().min(1, t("auth.passwordRequired"))
  }), [t]);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    setError,
  } = useForm<FormData>({
    resolver: zodResolver(schema),
  });

  useEffect(() => {
    setIsHydrated(true);
    let cancelled = false;
    void getAuthBootstrapStatus()
      .then((res) => {
        if (!cancelled && res.code === 0 && res.data?.localSingleUser) {
          setLocalModeAvailable(true);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const onLocalContinue = async () => {
    setLocalSigningIn(true);
    try {
      const result = await localLogin();
      if (result.code === 0) {
        router.replace(safeRedirectTarget(searchParams.get("next")));
      } else {
        setError("root", { message: t("auth.loginFailed") });
      }
    } catch (error) {
      setError("root", {
        message: isGatewayUnreachable(error)
          ? t("auth.gatewayUnreachable").replace("{url}", gatewayBaseUrl)
          : t("auth.loginFailed")
      });
    } finally {
      setLocalSigningIn(false);
    }
  };

  const onSubmit = async (data: FormData) => {
    try {
      const result = await login({ email: data.email, password: data.password });
      if (result.code === 0) {
        router.replace(safeRedirectTarget(searchParams.get("next")));
      } else {
        setError("root", { message: t("auth.loginFailed") });
      }
    } catch (error) {
      setError("root", {
        message: isGatewayUnreachable(error)
          ? t("auth.gatewayUnreachable").replace("{url}", gatewayBaseUrl)
          : t("auth.loginFailed")
      });
    }
  };

  return (
    <form
      method="post"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      className="forgebadger-animate-in flex flex-col gap-4"
      style={{ animationDelay: "60ms" }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="email" className="text-xs font-medium">
          {t("auth.email")}
        </Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          required
          aria-invalid={errors.email ? true : undefined}
          aria-describedby={errors.email ? "email-error" : undefined}
          {...register("email")}
        />
        {errors.email && (
          <p id="email-error" className="text-xs text-destructive">{errors.email.message}</p>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="password" className="text-xs font-medium">
            {t("auth.password")}
          </Label>
          <Link
            href="/forgot-password"
            className="text-xs font-medium text-brand underline-offset-4 hover:underline"
          >
            {t("auth.forgotPassword")}
          </Link>
        </div>
        <Input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          aria-invalid={errors.password ? true : undefined}
          aria-describedby={errors.password ? "password-error" : undefined}
          {...register("password")}
        />
        {errors.password && (
          <p id="password-error" className="text-xs text-destructive">{errors.password.message}</p>
        )}
      </div>
      {searchParams.get("passwordReset") === "1" && (
        <p className="rounded-md border border-brand/40 bg-brand/10 px-3 py-2 text-xs text-foreground">
          {t("auth.passwordResetSuccess")}
        </p>
      )}
      <div aria-live="polite" aria-atomic="true" className={errors.root ? undefined : "sr-only"}>
        {errors.root && (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {errors.root.message}
          </p>
        )}
      </div>
      <Button
        type="submit"
        disabled={!isHydrated || isSubmitting || localSigningIn}
        variant="brand" className="mt-1"
      >
        {isSubmitting ? t("auth.signingIn") : t("auth.signIn")}
      </Button>
      {localModeAvailable && (
        <Button
          type="button"
          variant="outline"
          disabled={!isHydrated || isSubmitting || localSigningIn}
          onClick={() => void onLocalContinue()}
        >
          {localSigningIn ? t("auth.signingInLocalMode") : t("auth.continueLocalMode")}
        </Button>
      )}
      <p className="text-xs text-muted-foreground">
        {t("auth.noAccount")}{" "}
        <Link href={safeRedirectTarget(searchParams.get("next")) === "/join" ? "/join" : `/register?next=${encodeURIComponent(safeRedirectTarget(searchParams.get("next")))}`} className="font-medium text-brand underline-offset-4 hover:underline">
          {t("auth.register")}
        </Link>
      </p>
    </form>
  );
}
