import { describe, expect, it } from 'vitest';
import { savedVideoUrl, startAddress } from '../../src/renderer/src/components/camera-form';
import type { CameraConfig } from '../../src/shared/types';

const saved = (videoSource: CameraConfig['videoSource'], videoUrl: string) => ({ id: 'c', name: 'C', host: '127.0.0.1', viscaPort: 52381, videoSource, videoUrl }) as CameraConfig;

describe('the video address while editing a camera', () => {
  it('a webcam is saved with its device even when nothing was touched', () => {
    expect(savedVideoUrl('webcam', { videoUrl: 'device-1', touched: false }, '127.0.0.1', 'tail2')).toBe('device-1');
  });

  it('switching to another source and back brings the saved address back', () => {
    const cam = saved('webcam', 'device-1');
    expect(startAddress(cam, 'rtsp')).toEqual({ videoUrl: '', touched: false });
    expect(startAddress(cam, 'webcam')).toEqual({ videoUrl: 'device-1', touched: true });
    expect(startAddress(saved('rtsp', 'rtsp://127.0.0.1:554/custom'), 'rtsp')).toEqual({ videoUrl: 'rtsp://127.0.0.1:554/custom', touched: true });
  });

  it('an address that is just the default keeps following the IP', () => {
    expect(startAddress(saved('rtsp', 'rtsp://127.0.0.1:8554/live'), 'rtsp').touched).toBe(false);
    expect(savedVideoUrl('rtsp', { videoUrl: 'rtsp://127.0.0.1:8554/live', touched: false }, '127.0.0.2', 'tail2')).toBe('rtsp://127.0.0.2:8554/live');
  });

  it('a stream address never ends up as a webcam device', () => {
    expect(startAddress(saved('rtsp', 'rtsp://127.0.0.1:554/custom'), 'webcam')).toEqual({ videoUrl: '', touched: false });
  });

  it('a new camera starts empty', () => {
    expect(startAddress(undefined, 'ndi')).toEqual({ videoUrl: '', touched: false });
  });
});
