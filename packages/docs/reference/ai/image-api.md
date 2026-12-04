# ImageAPI

Image generation, editing, and analysis APIs.

## `ai.image.generate`

### `get(request, ctx?)`

```typescript
const response = await ai.image.generate.get({
  prompt: 'A sunset over mountains',
  size: '1024x1024',
  quality: 'high',
  n: 1,
});
```

### `stream(request, ctx?)`

Stream image generation progress.

### Request: `ImageGenerationRequest`

```typescript
interface ImageOutputOptions {          // shared by generation and editing
  prompt: string;
  n?: number;
  size?: string;                        // WIDTHxHEIGHT; the nearest size the model supports is used
  quality?: ImageQuality;               // 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  background?: 'transparent' | 'opaque' | 'auto';
  outputFormat?: 'png' | 'jpeg' | 'webp';
  outputCompression?: number;           // 0-100, for jpeg and webp
  responseFormat?: 'url' | 'b64_json';
  streamCount?: number;                 // partial images to stream
  seed?: number;
  userIdentifier?: string;
}

interface ImageGenerationRequest extends ImageOutputOptions {
  style?: 'vivid' | 'natural';
  moderation?: 'auto' | 'low';
}
```

Models accept different subsets of these.

### Response: `ImageGenerationResponse`

```typescript
interface ImageGenerationResponse {
  images: Array<{
    url?: string;
    b64_json?: string;
    revisedPrompt?: string;
  }>;
  usage?: Usage;
}
```

## `ai.image.edit`

### `get(request, ctx?)`

```typescript
const response = await ai.image.edit.get({
  image: './photo.png',
  prompt: 'Add a hat to the person',
  mask: './mask.png',
  size: '1024x1024',
});
```

### Request: `ImageEditRequest`

```typescript
interface ImageEditRequest extends ImageOutputOptions {
  image: Resource;
  references?: Resource[];              // more images to combine with or take reference from
  mask?: Resource;                      // the region to edit
  inputFidelity?: 'low' | 'high';
}
```

## `ai.image.analyze`

### `get(request, ctx?)`

```typescript
const response = await ai.image.analyze.get({
  images: ['./photo.jpg'],
  prompt: 'Describe this image',
});
```

### Request: `ImageAnalyzeRequest`

```typescript
interface ImageAnalyzeRequest {
  prompt: string;
  images: string[];                     // image URLs or base64 data
  maxTokens?: number;
  temperature?: number;
}
```
