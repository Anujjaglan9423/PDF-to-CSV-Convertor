/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from 'react';
import { GoogleGenAI, Type } from "@google/genai";
import * as pdfjsLib from 'pdfjs-dist';
// @ts-ignore - pdf.worker.mjs is not in the types but exists in the package
import pdfWorker from 'pdfjs-dist/build/pdf.worker.mjs?url';
import Papa from 'papaparse';
import { 
  Upload, 
  FileText, 
  Download, 
  Loader2, 
  CheckCircle2, 
  AlertCircle,
  Table as TableIcon,
  Trash2,
  ChevronRight,
  ChevronLeft
} from 'lucide-react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

// Utility for tailwind classes
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Set up PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

interface Question {
  qNo: string;
  questionText: string;
  options: string;
  examDetails: string;
  correctAnswer: string;
  explanationSummary: string;
  imageBbox?: number[]; // [ymin, xmin, ymax, xmax] in normalized 0-1000 coordinates
  imageDataUrl?: string;
}

const GEMINI_MODEL = "gemini-3-flash-preview";

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [questions, setQuestions] = useState<Question[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile && selectedFile.type === 'application/pdf') {
      setFile(selectedFile);
      setError(null);
      setQuestions([]);
    } else {
      setError("Please select a valid PDF file.");
    }
  };

  const processPDF = async () => {
    if (!file) return;

    setIsProcessing(true);
    setError(null);
    setQuestions([]);

    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      const totalPages = pdf.numPages;
      setProgress({ current: 0, total: totalPages });

      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
      const allExtractedQuestions: Question[] = [];

      for (let i = 1; i <= totalPages; i++) {
        setProgress(prev => ({ ...prev, current: i }));
        const page = await pdf.getPage(i);
        
        // Render page to canvas
        const viewport = page.getViewport({ scale: 2.0 }); // Higher scale for better OCR
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.height = viewport.height;
        canvas.width = viewport.width;

        if (context) {
          await page.render({ 
            canvasContext: context as any, 
            viewport 
          } as any).promise;
          const base64Image = canvas.toDataURL('image/jpeg', 0.8).split(',')[1];

          // Call Gemini
          const response = await ai.models.generateContent({
            model: GEMINI_MODEL,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: "image/jpeg",
                    data: base64Image,
                  },
                },
                {
                  text: `Extract all multiple-choice questions from this exam page. 
                  The page has a two-column layout. Each question usually has a number (e.g., 1., 2.), question text, and four options labeled (a), (b), (c), (d).
                  Below each question or group of questions, there is an 'Ans.' block which contains the correct answer letter and a detailed explanation (often starting with 'व्याख्या' or 'Ans.').
                  
                  IMPORTANT: 
                  1. If a question contains a diagram, image, or figure (like a Venn diagram, mirror question, or geometry), describe the visual content accurately within the 'questionText' field in brackets, e.g., [Image: A Venn diagram showing set A and B intersecting...].
                  2. For any question with a diagram/figure, provide the bounding box of that figure in the 'imageBbox' field as an array of 4 numbers [ymin, xmin, ymax, xmax] in normalized coordinates from 0 to 1000.
                  3. Extract the 'explanationSummary' by summarizing the text found in the 'Ans.' block associated with that question.
                  4. If 'examDetails' (like 'उत्तराखण्ड डी.एल.एड परीक्षा') is mentioned at the top or bottom of the page, include it for every question on that page.
                  
                  Return the data as a JSON array of objects with exactly these keys:
                  - qNo: The question number (string).
                  - questionText: The text of the question (string).
                  - options: All options as a single string (string).
                  - examDetails: The exam name/year (string).
                  - correctAnswer: The correct option letter, e.g., '(a)' (string).
                  - explanationSummary: A concise summary of the explanation (string).
                  - imageBbox: [ymin, xmin, ymax, xmax] normalized coordinates (array of numbers, optional).`,
                },
              ],
            },
            config: {
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    qNo: { type: Type.STRING },
                    questionText: { type: Type.STRING },
                    options: { type: Type.STRING },
                    examDetails: { type: Type.STRING },
                    correctAnswer: { type: Type.STRING },
                    explanationSummary: { type: Type.STRING },
                    imageBbox: { 
                      type: Type.ARRAY,
                      items: { type: Type.NUMBER }
                    },
                  },
                  required: ["qNo", "questionText", "options", "correctAnswer", "explanationSummary"],
                },
              },
            },
          });

          try {
            const pageQuestions: Question[] = JSON.parse(response.text || "[]");
            
            // Process images if bounding boxes are provided
            for (const q of pageQuestions) {
              if (q.imageBbox && q.imageBbox.length === 4) {
                const [ymin, xmin, ymax, xmax] = q.imageBbox;
                const cropCanvas = document.createElement('canvas');
                const cropCtx = cropCanvas.getContext('2d');
                
                const x = (xmin / 1000) * canvas.width;
                const y = (ymin / 1000) * canvas.height;
                const w = ((xmax - xmin) / 1000) * canvas.width;
                const h = ((ymax - ymin) / 1000) * canvas.height;
                
                cropCanvas.width = w;
                cropCanvas.height = h;
                
                if (cropCtx) {
                  cropCtx.drawImage(canvas, x, y, w, h, 0, 0, w, h);
                  q.imageDataUrl = cropCanvas.toDataURL('image/png');
                }
              }
            }

            allExtractedQuestions.push(...pageQuestions);
            setQuestions(prev => [...prev, ...pageQuestions]);
          } catch (e) {
            console.error("Failed to parse JSON for page", i, e);
          }
        }
      }

      setIsProcessing(false);
    } catch (err: any) {
      console.error(err);
      setError(err.message || "An error occurred during processing.");
      setIsProcessing(false);
    }
  };

  const downloadCSV = () => {
    const csv = Papa.unparse(questions);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `${file?.name.replace('.pdf', '') || 'exam'}_converted.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const totalPages = Math.ceil(questions.length / itemsPerPage);
  const paginatedQuestions = questions.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  return (
    <div className="min-h-screen bg-[#F5F5F0] text-[#141414] font-sans p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        {/* Header */}
        <header className="mb-12 text-center">
          <h1 className="text-4xl md:text-6xl font-serif italic mb-4 tracking-tight">
            Exam PDF to CSV
          </h1>
          <p className="text-[#5A5A40] max-w-2xl mx-auto">
            Upload your exam PDFs with diagrams. Our AI will extract questions, options, and explanations into a structured CSV format, even describing visual elements.
          </p>
        </header>

        {/* Upload Section */}
        <div className="bg-white rounded-3xl p-8 shadow-sm border border-[#141414]/5 mb-8">
          <div 
            className={cn(
              "border-2 border-dashed rounded-2xl p-12 flex flex-col items-center justify-center transition-all cursor-pointer",
              file ? "border-emerald-500 bg-emerald-50/30" : "border-[#141414]/10 hover:border-[#141414]/30"
            )}
            onClick={() => fileInputRef.current?.click()}
          >
            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={handleFileChange} 
              accept=".pdf" 
              className="hidden" 
            />
            {file ? (
              <div className="flex flex-col items-center">
                <div className="w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center mb-4">
                  <CheckCircle2 className="text-emerald-600 w-8 h-8" />
                </div>
                <p className="font-medium text-lg mb-1">{file.name}</p>
                <p className="text-sm text-[#5A5A40]">{(file.size / 1024 / 1024).toFixed(2)} MB</p>
              </div>
            ) : (
              <div className="flex flex-col items-center">
                <div className="w-16 h-16 bg-[#F5F5F0] rounded-full flex items-center justify-center mb-4">
                  <Upload className="text-[#5A5A40] w-8 h-8" />
                </div>
                <p className="font-medium text-lg mb-1">Click to upload PDF</p>
                <p className="text-sm text-[#5A5A40]">or drag and drop your file here</p>
              </div>
            )}
          </div>

          <div className="mt-8 flex flex-col sm:flex-row gap-4 justify-center">
            <button
              onClick={processPDF}
              disabled={!file || isProcessing}
              className={cn(
                "px-8 py-4 rounded-full font-medium flex items-center justify-center gap-2 transition-all",
                !file || isProcessing 
                  ? "bg-[#E4E3E0] text-[#5A5A40] cursor-not-allowed" 
                  : "bg-[#141414] text-white hover:bg-[#2A2A2A] shadow-lg active:scale-95"
              )}
            >
              {isProcessing ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Processing Page {progress.current}/{progress.total}
                </>
              ) : (
                <>
                  <FileText className="w-5 h-5" />
                  Convert to CSV
                </>
              )}
            </button>

            {questions.length > 0 && (
              <button
                onClick={downloadCSV}
                className="px-8 py-4 rounded-full font-medium bg-emerald-600 text-white hover:bg-emerald-700 flex items-center justify-center gap-2 shadow-lg active:scale-95 transition-all"
              >
                <Download className="w-5 h-5" />
                Download CSV ({questions.length} Questions)
              </button>
            )}
          </div>

          {error && (
            <div className="mt-6 p-4 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3 text-red-700">
              <AlertCircle className="w-5 h-5 flex-shrink-0" />
              <p className="text-sm">{error}</p>
            </div>
          )}
        </div>

        {/* Results Section */}
        {questions.length > 0 && (
          <div className="bg-white rounded-3xl shadow-sm border border-[#141414]/5 overflow-hidden">
            <div className="p-6 border-bottom border-[#141414]/5 flex items-center justify-between bg-[#F9F9F7]">
              <div className="flex items-center gap-2">
                <TableIcon className="w-5 h-5 text-[#5A5A40]" />
                <h2 className="font-serif italic text-xl">Extracted Questions</h2>
              </div>
              <button 
                onClick={() => {
                  setQuestions([]);
                  setFile(null);
                }}
                className="text-red-500 hover:text-red-600 text-sm flex items-center gap-1"
              >
                <Trash2 className="w-4 h-4" />
                Clear All
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#F5F5F0] border-b border-[#141414]/5">
                    <th className="p-4 text-xs uppercase tracking-wider font-semibold text-[#5A5A40] w-16">No.</th>
                    <th className="p-4 text-xs uppercase tracking-wider font-semibold text-[#5A5A40]">Question</th>
                    <th className="p-4 text-xs uppercase tracking-wider font-semibold text-[#5A5A40]">Options</th>
                    <th className="p-4 text-xs uppercase tracking-wider font-semibold text-[#5A5A40] w-20 text-center">Ans</th>
                    <th className="p-4 text-xs uppercase tracking-wider font-semibold text-[#5A5A40]">Explanation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#141414]/5">
                  {paginatedQuestions.map((q, idx) => (
                    <tr key={idx} className="hover:bg-[#F9F9F7] transition-colors">
                      <td className="p-4 font-mono text-sm">{q.qNo}</td>
                      <td className="p-4 text-sm leading-relaxed max-w-md">
                        <div className="flex flex-col gap-3">
                          {q.imageDataUrl && (
                            <div className="bg-white p-2 border border-[#141414]/5 rounded-lg shadow-sm max-w-[200px]">
                              <img 
                                src={q.imageDataUrl} 
                                alt={`Figure for Q${q.qNo}`} 
                                className="w-full h-auto rounded"
                                referrerPolicy="no-referrer"
                              />
                            </div>
                          )}
                          <div>
                            {q.questionText.includes('[Image:') ? (
                              <span>
                                {q.questionText.split(/\[Image:.*?\]/).map((part, i, arr) => (
                                  <React.Fragment key={i}>
                                    {part}
                                    {i < arr.length - 1 && (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800 my-1">
                                        {q.questionText.match(/\[Image:.*?\]/)?.[0]}
                                      </span>
                                    )}
                                  </React.Fragment>
                                ))}
                              </span>
                            ) : q.questionText}
                          </div>
                        </div>
                      </td>
                      <td className="p-4 text-xs text-[#5A5A40] italic">{q.options}</td>
                      <td className="p-4 text-center">
                        <span className="inline-block px-2 py-1 bg-[#141414] text-white rounded text-xs font-bold">
                          {q.correctAnswer}
                        </span>
                      </td>
                      <td className="p-4 text-sm text-[#5A5A40] leading-relaxed max-w-xs truncate hover:whitespace-normal">
                        {q.explanationSummary}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="p-6 flex items-center justify-between border-t border-[#141414]/5">
                <p className="text-sm text-[#5A5A40]">
                  Showing {(currentPage - 1) * itemsPerPage + 1} to {Math.min(currentPage * itemsPerPage, questions.length)} of {questions.length}
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="p-2 rounded-full hover:bg-[#F5F5F0] disabled:opacity-30 transition-all"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <span className="text-sm font-medium">Page {currentPage} of {totalPages}</span>
                  <button
                    onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="p-2 rounded-full hover:bg-[#F5F5F0] disabled:opacity-30 transition-all"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <footer className="mt-20 text-center text-[#5A5A40] text-sm pb-8">
        <p>© {new Date().getFullYear()} Exam PDF to CSV Converter • Powered by Gemini AI</p>
      </footer>
    </div>
  );
}
