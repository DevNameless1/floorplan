// gRPC in Go: when two services in the codebase share a name (every microservice has its own OpsService), each
// Go server and client is matched to the .proto it imports, not to whichever copy was read first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grpcRoutes } from '../skills/floorplan/scripts/lib/grpc.mjs';

const proto = (pkg) => `syntax = "proto3";\npackage ${pkg};\nservice OpsService {\n  rpc Ping(PingRequest) returns (PingResponse);\n}\n`;
const server = (mod, gen) => `package v1\n\nimport (\n\topsv1pb "${mod}/gen/${gen}"\n)\n\ntype Handler struct {\n\topsv1pb.UnimplementedOpsServiceServer\n}\n\nfunc (h *Handler) Ping(ctx context.Context, r *opsv1pb.PingRequest) (*opsv1pb.PingResponse, error) { return nil, nil }\n`;
const client = (mod, gen) => `package x\n\nimport opsv1pb "${mod}/gen/${gen}"\n\nfunc call(ctx context.Context) { c := opsv1pb.NewOpsServiceClient(conn); c.Ping(ctx, nil) }\n`;
const FILES = {
  'escrow/backend/proto/escrow/api/ops/v1/service.proto': proto('escrow.api.ops.v1'),
  'escrow/backend/internal/handler/ops/v1/ops.go': server('git.x/escrow/backend', 'escrow/api/ops/v1'),
  'members/backend/proto/members_registry/api/ops/v1/service.proto': proto('members_registry.api.ops.v1'),
  'members/backend/internal/handler/ops/v1/ops.go': server('git.x/members/backend', 'members_registry/api/ops/v1'),
  'tools/ping/main.go': client('git.x/members/backend', 'members_registry/api/ops/v1'),
};

test('each Go server and client gets the service from the .proto it imports, when names repeat', () => {
  const files = Object.keys(FILES).map((path) => ({ path, lang: path.endsWith('.proto') ? 'protobuf' : 'go' }));
  const routes = [];
  grpcRoutes(files, routes, (p) => FILES[p]);
  const at = Object.fromEntries(routes.map((r) => [r.file, r.path]));
  assert.equal(at['escrow/backend/internal/handler/ops/v1/ops.go'], '/escrow.api.ops.v1.OpsService/Ping');
  assert.equal(at['members/backend/internal/handler/ops/v1/ops.go'], '/members_registry.api.ops.v1.OpsService/Ping');
  assert.deepEqual(files.find((f) => f.path === 'tools/ping/main.go').calls.map((c) => c.path), ['/members_registry.api.ops.v1.OpsService/Ping']);
});

test('a copy of another service’s .proto (same package) adds no routes and its callers reach the real server', () => {
  const user = `syntax = "proto3";\npackage auth.api.user.v1;\nservice UserService {\n  rpc GetByUserID(Req) returns (Res);\n}\n`;
  const F = {
    'auth/backend/proto/auth/api/user/v1/service.proto': user,
    'auth/backend/internal/servers/user.go': `package servers\n\nimport userpb "git.x/auth/backend/gen/auth/api/user/v1"\n\ntype UserServer struct {\n\tuserpb.UnimplementedUserServiceServer\n}\n\nfunc (s *UserServer) GetByUserID(ctx context.Context, r *userpb.Req) (*userpb.Res, error) { return nil, nil }\n`,
    // members keeps a copy of auth's contract, and a client generated from it
    'members/backend/proto/auth/api/user/v1/service.proto': user,
    'members/backend/internal/client/auth/auth.go': `package auth\n\nimport userpb "git.x/members/backend/gen/auth/api/user/v1"\n\nfunc get(ctx context.Context) { c := userpb.NewUserServiceClient(conn); c.GetByUserID(ctx, nil) }\n`,
  };
  const files = Object.keys(F).map((path) => ({ path, lang: path.endsWith('.proto') ? 'protobuf' : 'go' }));
  const routes = [];
  grpcRoutes(files, routes, (p) => F[p]);
  assert.deepEqual(routes.map((r) => r.file), ['auth/backend/internal/servers/user.go'], 'no route on the copy');
  assert.deepEqual(files.find((f) => f.path.endsWith('client/auth/auth.go')).calls.map((c) => c.path), ['/auth.api.user.v1.UserService/GetByUserID']);
});
