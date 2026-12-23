import { DolfinhosModule, type DolfinhosModuleOptions } from 'dolfinhos/nestjs';
import { type DynamicModule, Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ClientesController, NegociosController } from './controllers.js';
import { Crm } from './crm.js';
import { Idempotencia } from './idempotencia.js';
import { LoginController, LoginGuard } from './login.js';

@Module({})
export class AppModule {
  static com(dolfinhos: DolfinhosModuleOptions<any>): DynamicModule {
    return {
      module: AppModule,
      imports: [DolfinhosModule.forRoot(dolfinhos)],
      controllers: [LoginController, ClientesController, NegociosController],
      providers: [
        Crm,
        { provide: APP_GUARD, useClass: LoginGuard },
        { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
        { provide: APP_INTERCEPTOR, useClass: Idempotencia },
      ],
    };
  }
}
