import type { ClerkProvider } from "@clerk/nextjs";

type Props = React.ComponentProps<typeof ClerkProvider>;

const pill = { borderRadius: "999px", minHeight: "46px" } as const;
const glassField = { background: "color-mix(in oklab, var(--surface-solid) 72%, transparent)", border: "1px solid color-mix(in oklab, var(--text) 14%, transparent)", boxShadow: "none" } as const;

/**
 * Clerk's prebuilt screens in Exora's look: Urbanist, pill fields and buttons, a black primary button, and no card of
 * their own (the page puts them in one frosted-glass card). Colours are the app's CSS variables, so dark mode and the
 * accent choice follow along.
 */
export const clerkAppearance: NonNullable<Props["appearance"]> = {
  variables: {
    fontFamily: "var(--font-urbanist), system-ui, sans-serif",
    fontSize: "0.9375rem",
    colorPrimary: "var(--primary)",
    colorPrimaryForeground: "var(--on-primary)",
    colorForeground: "var(--text)",
    colorMutedForeground: "var(--muted)",
    colorBackground: "transparent",
    colorInput: "transparent",
    colorInputForeground: "var(--text)",
    colorDanger: "var(--danger-ink)",
    colorSuccess: "var(--ok-ink)",
    borderRadius: "1rem",
  },
  elements: {
    rootBox: { width: "100%" },
    // overflow visible: Clerk clips its card box, which cut off the "Last used" badge that sits above the first button.
    cardBox: { width: "100%", boxShadow: "none", border: "none", background: "transparent", borderRadius: 0, overflow: "visible" },
    card: { padding: 0, gap: "1.25rem", boxShadow: "none", border: "none", background: "transparent" },
    header: { textAlign: "left", gap: "0.25rem", marginBottom: "0.5rem" },
    headerTitle: { fontSize: "1.75rem", fontWeight: 600, letterSpacing: "-0.02em", lineHeight: 1.15 },
    headerSubtitle: { fontSize: "0.875rem", color: "var(--muted)" },
    socialButtonsBlockButton: { ...pill, ...glassField, fontWeight: 600, "&:hover": { background: "color-mix(in oklab, var(--surface-solid) 92%, transparent)" } },
    socialButtonsBlockButtonText: { fontWeight: 600 },
    dividerLine: { background: "color-mix(in oklab, var(--text) 10%, transparent)" },
    dividerText: { color: "var(--muted)", fontSize: "0.75rem" },
    formFieldLabel: { fontSize: "0.75rem", color: "var(--muted)", fontWeight: 500 },
    formFieldInput: { ...pill, ...glassField, paddingInline: "1.1rem", "&:focus": { borderColor: "color-mix(in oklab, var(--text) 45%, transparent)", boxShadow: "0 0 0 3px color-mix(in oklab, var(--text) 8%, transparent)" } },
    otpCodeFieldInput: { ...glassField, borderRadius: "14px" },
    formButtonPrimary: { ...pill, background: "var(--primary)", color: "var(--on-primary)", backgroundImage: "none", boxShadow: "var(--shadow-float)", fontSize: "0.9375rem", fontWeight: 600, textTransform: "none", "&::after": { display: "none" }, "&:hover, &:focus, &:active": { background: "var(--primary-hover)", backgroundImage: "none" } },
    formFieldAction: { color: "var(--text)", fontWeight: 600 },
    formResendCodeLink: { color: "var(--text)", fontWeight: 600 },
    identityPreview: { ...pill, ...glassField, paddingInline: "1rem" },
    identityPreviewEditButton: { color: "var(--text)" },
    alert: { borderRadius: "14px" },
    footer: { background: "transparent", marginTop: "0.5rem", paddingTop: "0.75rem", "& + div": { background: "transparent" } },
    footerAction: { background: "transparent", justifyContent: "center" },
    footerActionText: { color: "var(--muted)" },
    footerActionLink: { color: "var(--text)", fontWeight: 600 },
    footerPages: { background: "transparent" },
  },
};

export const clerkLocalization: NonNullable<Props["localization"]> = {
  signIn: { start: { title: "Welcome back", titleCombined: "Welcome back", subtitle: "Sign in to see where every order stands.", subtitleCombined: "Sign in to see where every order stands." } },
  signUp: { start: { title: "Create your account", titleCombined: "Create your account", subtitle: "Then set up your company in a minute.", subtitleCombined: "Then set up your company in a minute." } },
};
