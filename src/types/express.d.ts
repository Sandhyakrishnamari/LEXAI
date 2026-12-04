declare module 'express' {
  import type { AuthRequest, ExpressResponse, NextFn } from '../middleware/auth.ts';

  function express(): express.Router;
  namespace express {
    export type RequestHandler = (
      req: AuthRequest,
      res: ExpressResponse,
      next: NextFn
    ) => unknown;

    export interface Router {
      get(path: string, ...handlers: RequestHandler[]): void;
      post(path: string, ...handlers: RequestHandler[]): void;
      patch(path: string, ...handlers: RequestHandler[]): void;
      delete(path: string, ...handlers: RequestHandler[]): void;
    }

    export function Router(): Router;
  }
  export = express;
}
