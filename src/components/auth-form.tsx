"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import { Button, Card, ErrorText, Input, Label } from "./ui";

export const AuthForm = ({ mode }: { mode: "login" | "signup" }) => {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const isSignup = mode === "signup";

  // onSubmit and not a form action: an action resets the form, which would
  // clear the email after a wrong password
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    const email = String(formData.get("email"));
    const password = String(formData.get("password"));

    const result = isSignup
      ? await authClient.signUp.email({
          email,
          password,
          name: String(formData.get("name")),
        })
      : await authClient.signIn.email({ email, password });

    if (result.error) {
      setError(result.error.message ?? "Something went wrong");
      setPending(false);
      return;
    }
    router.push("/");
    router.refresh();
  };

  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <Card className="w-full max-w-sm p-6">
        <h1 className="text-lg font-semibold tracking-tight">
          {isSignup ? "Create your account" : "Sign in"}
        </h1>
        <form onSubmit={submit} className="mt-5 flex flex-col gap-4">
          {isSignup && (
            <Label text="Name">
              <Input name="name" required autoComplete="name" />
            </Label>
          )}
          <Label text="Email">
            <Input name="email" type="email" required autoComplete="email" />
          </Label>
          <Label text="Password">
            <Input
              name="password"
              type="password"
              required
              minLength={8}
              autoComplete={isSignup ? "new-password" : "current-password"}
            />
          </Label>
          <ErrorText>{error}</ErrorText>
          <Button type="submit" disabled={pending}>
            {pending ? "Please wait…" : isSignup ? "Create account" : "Sign in"}
          </Button>
        </form>
        <p className="mt-4 text-stone-500">
          {isSignup ? "Already have an account? " : "New here? "}
          <Link
            href={isSignup ? "/login" : "/signup"}
            className="font-medium text-accent hover:underline"
          >
            {isSignup ? "Sign in" : "Create an account"}
          </Link>
        </p>
      </Card>
    </main>
  );
};
