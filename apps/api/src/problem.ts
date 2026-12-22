import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Problem } from "@exora/shared";
import { ZodError } from "zod";

/** Every error leaves as RFC 7807 problem+json. Unknown errors are logged and hidden. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<{ status(n: number): { type(t: string): { send(b: unknown): void } } }>();
    let body: Problem;
    if (e instanceof ZodError) body = { type: "about:blank", title: "Invalid request", status: 400, errors: e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`) };
    else if (e instanceof HttpException) {
      const r = e.getResponse();
      body = { type: "about:blank", title: e.message, status: e.getStatus(), ...(typeof r === "object" && r && "errors" in r ? { errors: (r as { errors: string[] }).errors } : {}),
        // Structured detail some errors carry (a rule's problems with their paths, the rules it collides with)
        ...(typeof r === "object" && r && "issues" in r ? { issues: (r as { issues: unknown }).issues } : {}), ...(typeof r === "object" && r && "conflicts" in r ? { conflicts: (r as { conflicts: unknown }).conflicts } : {}) } as Problem;
    } else { console.error(e); body = { type: "about:blank", title: "Something went wrong", status: HttpStatus.INTERNAL_SERVER_ERROR }; }
    reply.status(body.status).type("application/problem+json").send(body);
  }
}
