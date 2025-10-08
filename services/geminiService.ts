
import { GoogleGenAI, Type, Modality } from '@google/genai';
import { RoomType, DetectedObject } from '../types';

if (!process.env.API_KEY) {
  throw new Error("API_KEY environment variable is not set.");
}

const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

const getBase64 = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => resolve((reader.result as string).split(',')[1]);
        reader.onerror = (error) => reject(error);
    });
};

const dataUrlToBlob = (dataUrl: string) => {
    const [header, base64] = dataUrl.split(',');
    const mime = header.match(/:(.*?);/)?.[1] || 'image/png';
    const bstr = atob(base64);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
        u8arr[n] = bstr.charCodeAt(n);
    }
    return { blob: new Blob([u8arr], { type: mime }), mimeType: mime, base64: base64 };
};

export const validateImage = async (imageDataUrl: string, validationType: 'room' | 'material'): Promise<{ isValid: boolean; reason: string; }> => {
    try {
        const { base64, mimeType } = dataUrlToBlob(imageDataUrl);

        const prompts = {
            room: "Analyze this image. Is it a clear, well-lit photo of an indoor room where the floor is clearly visible and suitable for an interior design flooring change? The image must not be a close-up of a texture, a non-room scene, or an image with extreme perspective distortion.",
            material: "Analyze this image. Is it a flat, front-facing, evenly-lit texture swatch of a single material (like a single tile, a wood plank, or a piece of marble)? The image must not contain strong perspective, multiple objects, or be a photo of an entire room."
        };

        const response = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: {
                parts: [
                    { inlineData: { mimeType, data: base64 } },
                    { text: prompts[validationType] },
                ],
            },
            config: {
                responseMimeType: 'application/json',
                responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                        isValid: { type: Type.BOOLEAN, description: 'Whether the image meets the specified criteria.' },
                        reason: { type: Type.STRING, description: 'A brief, user-friendly explanation if the image is not valid (e.g., "No clear floor visible," or "Image is not a flat texture."). If valid, return "OK".' }
                    }
                }
            }
        });

        const jsonResponse = JSON.parse(response.text);
        return jsonResponse;

    } catch (error) {
        console.error("Image validation failed:", error);
        return { isValid: false, reason: "Could not validate the image. Please try again." };
    }
};


export const analyzeRoom = async (imageDataUrl: string, roomType: RoomType): Promise<DetectedObject[]> => {
  const { base64, mimeType } = dataUrlToBlob(imageDataUrl);

  const prompt = `Analyze this image of a ${roomType}. Identify the floor in the image. Provide a one-word lowercase label "floor" and its bounding box coordinates as normalized values from 0 to 1. If no floor is visible, return an empty list of objects.`;

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: {
      parts: [
        { inlineData: { mimeType: mimeType, data: base64 } },
        { text: prompt },
      ],
    },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          objects: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                label: { type: Type.STRING, description: 'The label for the object, which should always be "floor".' },
                boundingBox: {
                  type: Type.OBJECT,
                  properties: {
                    x1: { type: Type.NUMBER, description: "Top-left x-coordinate (normalized 0-1)" },
                    y1: { type: Type.NUMBER, description: "Top-left y-coordinate (normalized 0-1)" },
                    x2: { type: Type.NUMBER, description: "Bottom-right x-coordinate (normalized 0-1)" },
                    y2: { type: Type.NUMBER, description: "Bottom-right y-coordinate (normalized 0-1)" },
                  },
                },
              },
            },
          },
        },
      },
    }
  });

  const jsonResponse = JSON.parse(response.text);
  return jsonResponse.objects || [];
};


export const redesignObject = async (
  baseImageDataUrl: string,
  objectLabel: string,
  stylePrompt: string,
  materialImageDataUrls: string[] = [],
  povInstruction: string = ''
): Promise<string> => {
  const { base64: baseImageBase64, mimeType: baseImageMimeType } = dataUrlToBlob(baseImageDataUrl);
  
  const parts: any[] = [
    { inlineData: { mimeType: baseImageMimeType, data: baseImageBase64 } },
  ];

  let prompt: string;
  const basePrompt = `You are an expert AI interior designer. Your task is to perform a photorealistic redesign of the specified object (the ${objectLabel}) in the provided image. You must cover the **entire surface** of the ${objectLabel} uniformly and consistently with the new material and pattern. Do not leave any part of the original object visible. The application must look like a professional installation. Preserve the original image's lighting, shadows, highlights, and perspective on all OTHER objects. The final image must look completely real and seamlessly integrated. When applying a pattern (like tiles or grids), ensure it repeats naturally and conforms realistically to the surface's perspective. The pattern lines must follow the room's vanishing points, appearing smaller as they recede into the distance, and be affected by existing lighting and shadows.`;
  const finalFraming = povInstruction ? ` Re-render the entire scene ${povInstruction}.` : '';

  if (materialImageDataUrls && materialImageDataUrls.length > 0) {
    for (const url of materialImageDataUrls) {
      if(url) {
        const { base64: materialImageBase64, mimeType: materialImageMimeType } = dataUrlToBlob(url);
        parts.push({ inlineData: { mimeType: materialImageMimeType, data: materialImageBase64 } });
      }
    }

    if (materialImageDataUrls.length === 1) {
      prompt = `${basePrompt} Use ONLY the second image provided (the material swatch) to redesign the ${objectLabel}. Do NOT invent a new texture. Apply this material according to this style: "${stylePrompt}". Replicate the material's texture with high fidelity. The final application must be seamless and uniform across the entire surface.${finalFraming}`;
    } else {
      prompt = `${basePrompt} Using ONLY the provided material swatches (the images after the first one), redesign the ${objectLabel} in the first image. Create a creative, beautiful, and realistic flooring pattern that combines these materials in an aesthetically pleasing way. The application must be uniform and consistent across the entire ${objectLabel}. Examples could be a checkerboard pattern, alternating stripes, or a mosaic. The final design should look professionally done. ${stylePrompt}${finalFraming}`;
    }
  } else {
    prompt = `${basePrompt} Redesign the ${objectLabel} to perfectly match the description: "${stylePrompt}". The new design must cover the entire object surface evenly.${finalFraming}`;
  }

  parts.push({ text: prompt });

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash-image',
    contents: {
      parts: parts,
    },
    config: {
      responseModalities: [Modality.IMAGE, Modality.TEXT],
    },
  });
  
  const imagePart = response.candidates?.[0]?.content?.parts.find(part => part.inlineData);

  if (imagePart && imagePart.inlineData) {
    const newMimeType = imagePart.inlineData.mimeType;
    const newBase64Data = imagePart.inlineData.data;
    return `data:${newMimeType};base64,${newBase64Data}`;
  }

  throw new Error("The AI did not return a new image.");
};