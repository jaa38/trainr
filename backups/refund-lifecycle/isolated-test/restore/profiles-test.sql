--
-- PostgreSQL database dump
--

\restrict Swtja1z5PsXFI5BaLqcLIv6bo6GmPx8QDa9sOso3ra4am50Lshhw2vOEX9x6ans

-- Dumped from database version 17.11
-- Dumped by pg_dump version 17.11 (Homebrew)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    role text NOT NULL,
    first_name text,
    last_name text,
    avatar_url text,
    phone text,
    date_of_birth date,
    onboarding_completed boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    account_type_selected boolean DEFAULT false NOT NULL,
    CONSTRAINT profiles_role_check CHECK ((role = ANY (ARRAY['gym_goer'::text, 'trainer'::text])))
);


--
-- PostgreSQL database dump complete
--

\unrestrict Swtja1z5PsXFI5BaLqcLIv6bo6GmPx8QDa9sOso3ra4am50Lshhw2vOEX9x6ans

