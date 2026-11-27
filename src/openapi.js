/**
 * OpenAPI 3.1 description served at /api/v1/openapi.json.
 * Kept in code so the API and its documentation cannot drift apart silently.
 */
export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Breezeload API',
    version: '1.0.0',
    description:
      'Scriptable HTTP/HTTPS download manager with segmented downloads, pause/resume, a queue and live progress events.',
    license: { name: 'MIT' },
  },
  servers: [{ url: 'http://127.0.0.1:8787', description: 'Local Breezeload' }],
  security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
  tags: [
    { name: 'Downloads', description: 'Create and control downloads' },
    { name: 'System', description: 'Health, stats, config and events' },
  ],
  paths: {
    '/healthz': {
      get: {
        tags: ['System'],
        summary: 'Liveness check (no auth)',
        security: [],
        responses: {
          200: {
            description: 'Service is up',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', const: true },
                    version: { type: 'string' },
                    uptime: { type: 'integer' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/auth/verify': {
      get: {
        tags: ['System'],
        summary: 'Verify an API key',
        responses: {
          200: { description: 'Key is valid' },
          401: { $ref: '#/components/responses/Unauthorized' },
        },
      },
    },
    '/api/v1/info': {
      get: {
        tags: ['System'],
        summary: 'Server information',
        responses: {
          200: {
            description: 'Server details',
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
        },
      },
    },
    '/api/v1/tasks': {
      get: {
        tags: ['Downloads'],
        summary: 'List downloads',
        parameters: [
          {
            name: 'status',
            in: 'query',
            description: 'Comma-separated statuses',
            schema: { type: 'string', example: 'downloading,queued' },
          },
          { name: 'q', in: 'query', description: 'Search filename, URL or id', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 500 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
          {
            name: 'order',
            in: 'query',
            schema: { type: 'string', enum: ['newest', 'oldest'], default: 'newest' },
          },
        ],
        responses: {
          200: {
            description: 'Download list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['tasks', 'total'],
                  properties: {
                    tasks: { type: 'array', items: { $ref: '#/components/schemas/Task' } },
                    total: { type: 'integer' },
                  },
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
        },
      },
      post: {
        tags: ['Downloads'],
        summary: 'Create one or more downloads',
        description:
          'Accepts a single task object, an array of task objects, or an object with a `urls` array. Batch requests return partial success in `errors`.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                oneOf: [
                  { $ref: '#/components/schemas/AddTask' },
                  { type: 'array', items: { $ref: '#/components/schemas/AddTask' } },
                  {
                    type: 'object',
                    required: ['urls'],
                    properties: {
                      urls: {
                        type: 'array',
                        items: { oneOf: [{ type: 'string', format: 'uri' }, { $ref: '#/components/schemas/AddTask' }] },
                      },
                      dir: { type: 'string' },
                      connections: { type: 'integer', minimum: 1, maximum: 16 },
                      headers: { type: 'object', additionalProperties: { type: 'string' } },
                      start: { type: 'boolean', default: true },
                    },
                  },
                ],
              },
              examples: {
                single: {
                  summary: 'Single download',
                  value: {
                    url: 'https://example.com/ubuntu.iso',
                    connections: 8,
                    filename: 'ubuntu.iso',
                  },
                },
                batch: {
                  summary: 'Batch download',
                  value: { urls: ['https://example.com/a.zip', 'https://example.com/b.zip'], connections: 4 },
                },
              },
            },
          },
        },
        responses: {
          201: {
            description: 'Created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    task: { $ref: '#/components/schemas/Task' },
                    tasks: { type: 'array', items: { $ref: '#/components/schemas/Task' } },
                    errors: { type: 'array', items: { type: 'object' } },
                  },
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
        },
      },
    },
    '/api/v1/tasks/{id}': {
      parameters: [{ $ref: '#/components/parameters/TaskId' }],
      get: {
        tags: ['Downloads'],
        summary: 'Get one download',
        responses: {
          200: {
            description: 'Task',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { task: { $ref: '#/components/schemas/Task' } },
                },
              },
            },
          },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
      delete: {
        tags: ['Downloads'],
        summary: 'Remove a download',
        parameters: [
          {
            name: 'deleteFile',
            in: 'query',
            description: 'Also delete the downloaded file from disk',
            schema: { type: 'boolean', default: false },
          },
        ],
        responses: {
          200: { description: 'Removed' },
          404: { $ref: '#/components/responses/NotFound' },
        },
      },
    },
    '/api/v1/tasks/{id}/pause': {
      post: {
        tags: ['Downloads'],
        summary: 'Pause a download',
        parameters: [{ $ref: '#/components/parameters/TaskId' }],
        responses: {
          200: { description: 'Paused task' },
          409: { $ref: '#/components/responses/Conflict' },
        },
      },
    },
    '/api/v1/tasks/{id}/resume': {
      post: {
        tags: ['Downloads'],
        summary: 'Resume a paused or failed download',
        parameters: [{ $ref: '#/components/parameters/TaskId' }],
        responses: {
          200: { description: 'Queued task' },
          409: { $ref: '#/components/responses/Conflict' },
        },
      },
    },
    '/api/v1/tasks/{id}/cancel': {
      post: {
        tags: ['Downloads'],
        summary: 'Cancel a download and discard partial data',
        parameters: [{ $ref: '#/components/parameters/TaskId' }],
        responses: {
          200: { description: 'Canceled task' },
          409: { $ref: '#/components/responses/Conflict' },
        },
      },
    },
    '/api/v1/tasks/{id}/retry': {
      post: {
        tags: ['Downloads'],
        summary: 'Retry a failed or paused download',
        description: 'Pass `{"fresh": true}` to discard partial data and start over.',
        parameters: [{ $ref: '#/components/parameters/TaskId' }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { fresh: { type: 'boolean', default: false } } },
            },
          },
        },
        responses: {
          200: { description: 'Queued task' },
          409: { $ref: '#/components/responses/Conflict' },
        },
      },
    },
    '/api/v1/stats': {
      get: {
        tags: ['System'],
        summary: 'Aggregate stats and free disk space',
        responses: {
          200: {
            description: 'Stats',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Stats' } } },
          },
        },
      },
    },
    '/api/v1/config': {
      get: {
        tags: ['System'],
        summary: 'Read runtime configuration',
        responses: {
          200: {
            description: 'Config',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Config' } } },
          },
        },
      },
      patch: {
        tags: ['System'],
        summary: 'Update runtime configuration',
        description:
          'Changes take effect immediately and are persisted. The API key, host and port cannot be changed here.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ConfigPatch' },
              example: { maxConcurrent: 4, speedLimit: 5242880, connections: 8 },
            },
          },
        },
        responses: {
          200: { description: 'Updated config' },
          400: { $ref: '#/components/responses/BadRequest' },
        },
      },
    },
    '/api/v1/events': {
      get: {
        tags: ['System'],
        summary: 'Live server-sent events',
        description:
          'Emits `snapshot`, `task`, `stats`, `removed` and `config` events. EventSource cannot set headers, so `?token=` is accepted on this endpoint.',
        parameters: [
          { name: 'token', in: 'query', schema: { type: 'string' }, description: 'API key for EventSource clients' },
        ],
        responses: {
          200: {
            description: 'SSE stream',
            content: { 'text/event-stream': { schema: { type: 'string' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
        },
      },
    },
    '/api/v1/openapi.json': {
      get: {
        tags: ['System'],
        summary: 'This OpenAPI document (no auth)',
        security: [],
        responses: { 200: { description: 'OpenAPI document' } },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', description: 'Use your Breezeload API key' },
      apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
    parameters: {
      TaskId: {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'Download id',
      },
    },
    responses: {
      Unauthorized: {
        description: 'Missing or invalid API key',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
      BadRequest: {
        description: 'Invalid request',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
      NotFound: {
        description: 'Not found',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
      Conflict: {
        description: 'Invalid state transition',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      },
    },
    schemas: {
      AddTask: {
        type: 'object',
        required: ['url'],
        properties: {
          url: { type: 'string', format: 'uri', description: 'http:// or https:// URL' },
          filename: { type: 'string', description: 'Override the inferred filename' },
          dir: { type: 'string', description: 'Absolute download directory (defaults to config)' },
          connections: { type: 'integer', minimum: 1, maximum: 16 },
          headers: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Extra request headers (Authorization, Cookie, Referer, ...)',
          },
          start: { type: 'boolean', default: true, description: 'Set false to add paused' },
        },
      },
      Task: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          url: { type: 'string' },
          finalUrl: { type: 'string', nullable: true },
          host: { type: 'string', nullable: true },
          filename: { type: 'string' },
          dir: { type: 'string' },
          path: { type: 'string' },
          status: {
            type: 'string',
            enum: ['queued', 'downloading', 'paused', 'completed', 'failed', 'canceled'],
          },
          size: { type: 'integer', description: 'Total bytes, 0 when unknown' },
          downloaded: { type: 'integer' },
          progress: { type: 'number', nullable: true, description: '0–100, null when size is unknown' },
          speed: { type: 'integer', description: 'Bytes per second' },
          eta: { type: 'integer', nullable: true, description: 'Seconds remaining' },
          connections: { type: 'integer' },
          activeConnections: { type: 'integer' },
          resumable: { type: 'boolean' },
          segmented: { type: 'boolean' },
          createdAt: { type: 'string', format: 'date-time' },
          startedAt: { type: 'string', format: 'date-time', nullable: true },
          completedAt: { type: 'string', format: 'date-time', nullable: true },
          error: { type: 'string', nullable: true },
          errorCode: { type: 'string', nullable: true },
          message: { type: 'string', nullable: true },
        },
      },
      Stats: {
        type: 'object',
        properties: {
          total: { type: 'integer' },
          queued: { type: 'integer' },
          downloading: { type: 'integer' },
          paused: { type: 'integer' },
          completed: { type: 'integer' },
          failed: { type: 'integer' },
          canceled: { type: 'integer' },
          totalSpeed: { type: 'integer' },
          active: { type: 'integer' },
          completedBytes: { type: 'integer' },
          maxConcurrent: { type: 'integer' },
          speedLimit: { type: 'integer' },
          uptime: { type: 'integer' },
          uptimeHuman: { type: 'string' },
          version: { type: 'string' },
          downloadDir: { type: 'string' },
          disk: {
            type: 'object',
            nullable: true,
            properties: {
              path: { type: 'string' },
              free: { type: 'integer' },
              total: { type: 'integer' },
            },
          },
        },
      },
      Config: {
        type: 'object',
        properties: {
          host: { type: 'string' },
          port: { type: 'integer' },
          downloadDir: { type: 'string' },
          maxConcurrent: { type: 'integer' },
          connections: { type: 'integer' },
          speedLimit: { type: 'integer', description: '0 = unlimited' },
          autoResume: { type: 'boolean' },
          cors: { oneOf: [{ type: 'boolean' }, { type: 'string' }] },
          apiKey: { type: 'string' },
          version: { type: 'string' },
        },
      },
      ConfigPatch: {
        type: 'object',
        additionalProperties: false,
        properties: {
          downloadDir: { type: 'string' },
          maxConcurrent: { type: 'integer', minimum: 1, maximum: 10 },
          connections: { type: 'integer', minimum: 1, maximum: 16 },
          speedLimit: { type: 'integer', minimum: 0, description: 'bytes/sec; 0 = unlimited' },
          autoResume: { type: 'boolean' },
          cors: { oneOf: [{ type: 'boolean' }, { type: 'string' }] },
        },
      },
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string' },
              message: { type: 'string' },
              details: { type: 'object' },
            },
          },
          requestId: { type: 'string' },
        },
      },
    },
  },
};
